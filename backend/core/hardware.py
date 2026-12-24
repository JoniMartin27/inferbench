"""Detección de hardware: CPU, RAM, GPU (NVIDIA / AMD / Apple / CPU-only)."""

from __future__ import annotations

import json
import os
import platform
import re
import shlex
import shutil
import subprocess
from collections.abc import Sequence
from functools import lru_cache
from pathlib import Path
from typing import Literal

import psutil
from loguru import logger
from pydantic import BaseModel, computed_field

GpuVendor = Literal["nvidia", "amd", "apple", "intel", "unknown"]

# Parte de la RAM unificada que la GPU de un Mac puede usar.
APPLE_GPU_RAM_FRACTION = 0.7

# Por debajo, una AMD o Intel es la gráfica integrada del procesador: su memoria es la RAM.
MIN_DEDICATED_GB = 3.5

# Lo que se deja libre en cada tarjeta para el contexto de CUDA o Vulkan y para el escritorio.
NATIVE_MARGIN_GB = 0.8

# Los que cargan el modelo en una sola tarjeta aunque haya más. llama.cpp y Ollama lo reparten.
SINGLE_GPU_ENGINES = {"vllm", "sglang", "tgi", "stablediffusion"}
# Las imágenes de Docker que descargamos son las de CUDA.
NVIDIA_ONLY_ENGINES = {"vllm", "sglang", "tgi"}

# «AMD Radeon(TM) 8060S Graphics» va dentro del procesador; una «Radeon RX 7800 XT», no.
_AMD_INTEGRADA = re.compile(r"(?i)graphics\W*$")


class GPUInfo(BaseModel):
    vendor: GpuVendor
    name: str
    vram_gb: float
    driver: str | None = None
    index: int = 0


class CPUInfo(BaseModel):
    name: str
    arch: str
    physical_cores: int
    logical_cores: int
    freq_mhz: float | None = None


class HardwareInfo(BaseModel):
    os: str
    os_version: str
    cpu: CPUInfo
    ram_gb: float
    ram_available_gb: float
    gpus: list[GPUInfo]
    primary_vram_gb: float  # vram de la GPU principal (0 si CPU-only)

    @property
    def unified_memory(self) -> bool:
        """La VRAM sale de la misma RAM (Apple Silicon): no se pueden sumar."""
        return bool(self.gpus) and self.gpus[0].vendor == "apple"

    @property
    def _extra_gpus(self) -> list[GPUInfo]:
        """Las demás de la marca de la principal: entre ellas reparte llama.cpp las capas."""
        if self.unified_memory:
            return []
        return [g for g in self.gpus[1:] if g.vendor == self.gpus[0].vendor]

    @computed_field
    @property
    def total_vram_gb(self) -> float:
        """VRAM de todas las gráficas que trabajan juntas."""
        return round(self.primary_vram_gb + sum(g.vram_gb for g in self._extra_gpus), 2)

    @computed_field
    @property
    def usable_vram_gb(self) -> float:
        """Lo que puede ocupar un modelo entre todas ellas, sin lo que se queda la pantalla."""
        # La pantalla cuelga de una; en las demás solo se aparta lo que gasta el propio motor.
        extra = sum(max(0.0, g.vram_gb - max(0.5, g.vram_gb * 0.05)) for g in self._extra_gpus)
        return round(self.usable_primary_gb + extra, 2)

    @property
    def usable_primary_gb(self) -> float:
        """VRAM que puede ocupar un modelo: la de la tarjeta menos lo que se queda la pantalla.

        Con la total, un modelo de 7,6 GB salía «ok» en una gráfica de 8 GB y luego arrancaba
        con capas fuera de ella. Es una estimación estable para dar veredictos; un arranque se
        planifica con la VRAM libre medida (`native_vram_budget_gb`).
        """
        if self.primary_vram_gb <= 0 or self.unified_memory:
            return self.primary_vram_gb
        reserva = gpu_display_reserve_gb(self.primary_vram_gb)
        return round(max(0.0, self.primary_vram_gb - reserva), 2)


def _cpu_freq_mhz() -> float | None:
    """Frecuencia máxima del CPU, o None si la plataforma no la expone.

    `psutil.cpu_freq` **no existe como atributo en macOS**: psutil no implementa
    esa función ahí (Apple no publica la frecuencia por una API pública), así que
    no es que devuelva None, es que `psutil.cpu_freq` levanta AttributeError. El
    código anterior hacía `freq.max if freq else None`, que cubre el None pero no
    la ausencia, y reventaba `_detect_cpu()` → `_detect_static()` →
    `detect_hardware()`. Como `BenchmarkRunner.__init__` llama a
    `detect_hardware()`, en un Mac fallaba TODO benchmark, y con él el dashboard y
    el listado de compatibilidad.

    En Linux tampoco está garantizada: en contenedores y VMs sin
    `/sys/devices/system/cpu/cpu0/cpufreq` psutil devuelve None o levanta
    NotImplementedError. La frecuencia es informativa —no entra en ningún cálculo
    de compatibilidad ni de VRAM—, así que no saberla nunca debe romper nada.
    """
    sonda = getattr(psutil, "cpu_freq", None)
    if sonda is None:
        return None
    try:
        freq = sonda()
    except Exception as e:  # NotImplementedError, OSError… según plataforma
        logger.debug(f"cpu_freq no disponible: {e}")
        return None
    return freq.max if freq else None


def _detect_cpu() -> CPUInfo:
    name = platform.processor() or platform.machine() or "Unknown CPU"
    # En Linux platform.processor() suele estar vacío, intenta /proc/cpuinfo.
    if not name or name == platform.machine():
        try:
            with open("/proc/cpuinfo") as f:
                for line in f:
                    if line.lower().startswith("model name"):
                        name = line.split(":", 1)[1].strip()
                        break
        except OSError:
            pass
    return CPUInfo(
        name=name,
        arch=platform.machine(),
        physical_cores=psutil.cpu_count(logical=False) or 0,
        logical_cores=psutil.cpu_count(logical=True) or 0,
        freq_mhz=_cpu_freq_mhz(),
    )


def _detect_nvidia() -> list[GPUInfo]:
    try:
        import pynvml  # type: ignore
    except ImportError:
        return []
    try:
        pynvml.nvmlInit()
    except Exception as e:
        logger.debug(f"pynvml init failed: {e}")
        return []
    gpus: list[GPUInfo] = []
    try:
        count = pynvml.nvmlDeviceGetCount()
        try:
            driver = pynvml.nvmlSystemGetDriverVersion()
            if isinstance(driver, bytes):
                driver = driver.decode()
        except Exception:
            driver = None
        for i in range(count):
            handle = pynvml.nvmlDeviceGetHandleByIndex(i)
            name = pynvml.nvmlDeviceGetName(handle)
            if isinstance(name, bytes):
                name = name.decode()
            mem = pynvml.nvmlDeviceGetMemoryInfo(handle)
            gpus.append(
                GPUInfo(
                    vendor="nvidia",
                    name=name,
                    vram_gb=round(mem.total / (1024**3), 2),
                    driver=driver,
                    index=i,
                )
            )
    finally:
        try:
            pynvml.nvmlShutdown()
        except Exception:
            pass
    return gpus


def _detect_amd() -> list[GPUInfo]:
    """AMD via rocm-smi (Linux/Windows con ROCm). Best-effort."""
    if not shutil.which("rocm-smi"):
        return []
    try:
        out = subprocess.run(
            ["rocm-smi", "--showproductname", "--showmeminfo", "vram", "--json"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if out.returncode != 0:
            return []
        data = json.loads(out.stdout)
        gpus: list[GPUInfo] = []
        for idx, (_card, info) in enumerate(data.items()):
            name = info.get("Card series") or info.get("Card model") or "AMD GPU"
            vram_bytes = int(info.get("VRAM Total Memory (B)", 0) or 0)
            gpus.append(
                GPUInfo(
                    vendor="amd",
                    name=name,
                    vram_gb=round(vram_bytes / (1024**3), 2),
                    index=idx,
                )
            )
        return gpus
    except Exception as e:
        logger.debug(f"rocm-smi probe failed: {e}")
        return []


_PCI_VENDORS: dict[int, GpuVendor] = {0x1002: "amd", 0x8086: "intel"}


def _windows_adapters() -> list[tuple[str, str, str]]:
    """(nombre, id PCI, clave del registro) de cada adaptador de vídeo que hay ahora puesto."""
    import ctypes
    from ctypes import wintypes

    class DisplayDevice(ctypes.Structure):
        _fields_ = [
            ("cb", wintypes.DWORD),
            ("DeviceName", wintypes.WCHAR * 32),
            ("DeviceString", wintypes.WCHAR * 128),
            ("StateFlags", wintypes.DWORD),
            ("DeviceID", wintypes.WCHAR * 128),
            ("DeviceKey", wintypes.WCHAR * 128),
        ]

    out = []
    dev = DisplayDevice(cb=ctypes.sizeof(DisplayDevice))
    while ctypes.windll.user32.EnumDisplayDevicesW(None, len(out), ctypes.byref(dev), 0):
        out.append((dev.DeviceString, dev.DeviceID, dev.DeviceKey))
    return out


def _windows_vram_gb(clave: str) -> float:
    """La memoria propia que declara el driver. WMI no sirve: su campo no pasa de 4 GB."""
    import winreg

    ruta = re.sub(r"(?i)^\\registry\\machine\\", "", clave)
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, ruta) as k:
            valor, _ = winreg.QueryValueEx(k, "HardwareInformation.qwMemorySize")
    except OSError:
        return 0.0
    if isinstance(valor, bytes):
        valor = int.from_bytes(valor, "little")
    return round(valor / (1024**3), 2)


def _detect_windows() -> list[GPUInfo]:
    """AMD e Intel en Windows, sin instalar nada: lo que dice el driver de cada una."""
    if platform.system() != "Windows":
        return []
    gpus: dict[str, GPUInfo] = {}
    try:
        for nombre, pci, clave in _windows_adapters():
            m = re.search(r"(?i)VEN_([0-9A-F]{4})", pci)
            marca = _PCI_VENDORS.get(int(m[1], 16)) if m else None
            tarjeta = clave.rsplit("\\", 1)[0].lower()  # hay una entrada por salida de vídeo
            if marca and tarjeta not in gpus:
                gpus[tarjeta] = GPUInfo(
                    vendor=marca, name=nombre, vram_gb=_windows_vram_gb(clave), index=len(gpus)
                )
    except Exception as e:
        logger.debug(f"no se pudieron leer los adaptadores de vídeo: {e}")
    return list(gpus.values())


_DRM = Path("/sys/class/drm")


def _lspci_name(slot: str) -> str | None:
    """«Radeon RX 7800 XT» a partir de la dirección PCI, si está lspci."""
    if not shutil.which("lspci"):
        return None
    try:
        out = subprocess.run(
            ["lspci", "-mm", "-s", slot], capture_output=True, text=True, timeout=5
        )
        nombre = shlex.split(out.stdout)[3]
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None
    m = re.search(r"\[(.+)\]", nombre)
    return m[1] if m else nombre


def _detect_sysfs() -> list[GPUInfo]:
    """AMD e Intel en Linux, por lo que publica el núcleo: no hace falta ROCm."""
    if platform.system() != "Linux":
        return []
    gpus: list[GPUInfo] = []
    for tarjeta in sorted(_DRM.glob("card[0-9]*")):
        dev = tarjeta / "device"
        try:
            marca = _PCI_VENDORS.get(int((dev / "vendor").read_text(), 16))
            if "-" in tarjeta.name or not marca:  # card0-HDMI-A-1 es una salida
                continue
            if marca == "amd":
                octetos = int((dev / "mem_info_vram_total").read_text())
            else:
                # Intel no la publica; en una Arc la ventana PCI abarca toda la memoria, y en
                # una integrada son 256 MB.
                octetos = (dev / "resource2").stat().st_size
        except (OSError, ValueError):
            continue
        gpus.append(
            GPUInfo(
                vendor=marca,
                name=_lspci_name(dev.resolve().name)
                or f"{'AMD' if marca == 'amd' else 'Intel'} GPU",
                vram_gb=round(octetos / (1024**3), 2),
                index=len(gpus),
            )
        )
    return gpus


def _detect_apple() -> list[GPUInfo]:
    """Apple Silicon: GPU comparte memoria con la RAM (unified memory)."""
    # En un Mac con Intel la gráfica no comparte memoria ni la aprovechan los motores.
    if platform.system() != "Darwin" or platform.machine().lower() not in ("arm64", "aarch64"):
        return []
    try:
        out = subprocess.run(
            ["system_profiler", "SPDisplaysDataType"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if out.returncode != 0:
            return []
        text = out.stdout
        # Nombre del chip
        name_match = re.search(r"Chipset Model:\s*(.+)", text)
        name = name_match.group(1).strip() if name_match else "Apple GPU"
        # Memoria unificada: Metal solo deja a la GPU una parte de la RAM (~70 %).
        ram_gb = psutil.virtual_memory().total / (1024**3)
        vram_gb = round(ram_gb * APPLE_GPU_RAM_FRACTION, 2)
        return [GPUInfo(vendor="apple", name=name, vram_gb=vram_gb, index=0)]
    except Exception as e:
        logger.debug(f"system_profiler probe failed: {e}")
        return []


@lru_cache(maxsize=1)
def _detect_static() -> tuple[CPUInfo, tuple[GPUInfo, ...]]:
    """Detección cara (subprocesos nvidia-smi/wmi/system_profiler) cacheada.

    CPU y GPUs no cambian durante la sesión; sondearlas en cada request añadía
    ~30ms a /models/compat/all, /optimize/recommendations, dashboard, etc.
    La RAM disponible SÍ es dinámica y se recalcula aparte (psutil, ~0ms).
    """
    cpu = _detect_cpu()
    gpus: list[GPUInfo] = []
    gpus.extend(_detect_nvidia())
    otras = _detect_windows() or _detect_sysfs()
    if not any(g.vendor == "amd" for g in otras):
        otras += _detect_amd()
    otras = [g for g in otras if g.vram_gb >= MIN_DEDICATED_GB]
    aparte = [g for g in otras if g.vendor != "amd" or not _AMD_INTEGRADA.search(g.name)]
    # Una integrada con memoria reservada (Ryzen AI Max) sirve sola; llama.cpp la ignora si hay
    # una dedicada.
    gpus.extend(aparte or otras)
    gpus.extend(_detect_apple())
    return cpu, tuple(gpus)


def _primary_gpu(gpus: Sequence[GPUInfo]) -> GPUInfo | None:
    """La GPU con la que se planifica: la NVIDIA con más VRAM y, si no hay, la mayor.

    NVIDIA va delante porque los motores se ejecutan con CUDA. Es también la única
    fuente de verdad de qué tarjeta miran las lecturas de memoria libre.
    """
    candidatas = [g for g in gpus if g.vendor == "nvidia"] or list(gpus)
    return max(candidatas, key=lambda g: g.vram_gb, default=None)


def detect_hardware() -> HardwareInfo:
    """Detecta CPU, RAM y todas las GPUs disponibles (CPU/GPU cacheados).

    La GPU principal va SIEMPRE la primera de `gpus` (la UI enseña `gpus[0]`).
    """
    cpu, gpus_t = _detect_static()
    primary = _primary_gpu(gpus_t)
    gpus = [primary, *(g for g in gpus_t if g is not primary)] if primary else []
    vm = psutil.virtual_memory()
    ram_gb = round(vm.total / (1024**3), 2)
    ram_avail = round(vm.available / (1024**3), 2)

    return HardwareInfo(
        os=platform.system(),
        os_version=platform.version(),
        cpu=cpu,
        ram_gb=ram_gb,
        ram_available_gb=ram_avail,
        gpus=gpus,
        primary_vram_gb=primary.vram_gb if primary else 0.0,
    )


def llamacpp_accelerator() -> Literal["cuda", "vulkan", "cpu"]:
    """Con qué puede acelerar llama.cpp en este equipo (en un Mac va incluido en su binario).

    Vulkan y no ROCm ni SYCL para AMD e Intel: vale con el driver normal de cualquiera de ellas.
    """
    marcas = {g.vendor for g in detect_hardware().gpus}
    if "nvidia" in marcas:
        return "cuda"
    return "vulkan" if marcas & {"amd", "intel"} else "cpu"


# ---- Seguridad de VRAM para motores Docker (vLLM/SGLang/TGI) ----
# vLLM/SGLang pre-asignan `fraccion * VRAM_total`. En un equipo de una sola GPU que TAMBIÉN
# pinta la pantalla, pedir demasiado ahoga al compositor → cortes de vídeo y cuelgues. Por
# eso reservamos SIEMPRE un margen para el display y acotamos la fracción a lo realmente libre.


# NVML se inicializa UNA vez y se cachea el handle. Antes cada lectura de VRAM hacía
# nvmlInit()+nvmlShutdown() — caro y, en el bucle de generación (cada 8 tokens), añadía
# overhead que hasta sesgaba la medición de tok/s. Ahora init perezoso + handle reutilizado.
_nvml: dict = {"handle": None, "dead": False}


def _nvml_handle():
    """Handle de la GPU principal con NVML inicializado una sola vez.

    Es la misma tarjeta que `primary_vram_gb`: medir la libre de otra daría un presupuesto
    que no tiene nada que ver con el plan. None si no hay NVIDIA/pynvml.
    """
    if _nvml["handle"] is not None:
        return _nvml["handle"]
    if _nvml["dead"]:
        return None
    try:
        import pynvml  # type: ignore

        gpu = _primary_gpu(_detect_static()[1])
        if gpu is None or gpu.vendor != "nvidia":
            _nvml["dead"] = True
            return None
        pynvml.nvmlInit()  # idempotente (refcount); sin shutdown: el proceso lo limpia
        _nvml["handle"] = pynvml.nvmlDeviceGetHandleByIndex(gpu.index)
        return _nvml["handle"]
    except Exception:
        _nvml["dead"] = True  # no reintentar en cada llamada
        return None


def _nvml_mem():
    h = _nvml_handle()
    if h is None:
        return None
    try:
        import pynvml  # type: ignore

        return pynvml.nvmlDeviceGetMemoryInfo(h)
    except Exception:
        return None


def gpu_memory_gb() -> tuple[float, float]:
    """(libre, total) de la GPU principal en GiB, en vivo. (0, 0) si no hay NVIDIA/pynvml."""
    mem = _nvml_mem()
    if mem is None:
        return 0.0, 0.0
    return round(mem.free / (1024**3), 2), round(mem.total / (1024**3), 2)


def _nvml_extra_mem() -> list:
    """La memoria de las demás NVIDIA, que también usan llama.cpp y Ollama."""
    if _nvml_handle() is None:
        return []
    try:
        import pynvml  # type: ignore

        todas = [g for g in _detect_static()[1] if g.vendor == "nvidia"]
        principal = _primary_gpu(todas)
        return [
            pynvml.nvmlDeviceGetMemoryInfo(pynvml.nvmlDeviceGetHandleByIndex(g.index))
            for g in todas
            if g is not principal
        ]
    except Exception:
        return []


def gpu_used_gb() -> float:
    """VRAM usada entre todas las NVIDIA, en GiB (para el pico de una medición). 0 si no hay."""
    mem = _nvml_mem()
    if mem is None:
        return 0.0
    return round((mem.used + sum(m.used for m in _nvml_extra_mem())) / (1024**3), 2)


def gpu_display_reserve_gb(total_gb: float) -> float:
    """VRAM a reservar SIEMPRE para el display/escritorio (evita cortes de vídeo).

    Configurable con env `INFERBENCH_GPU_RESERVE_GB`. Por defecto generoso (2 GB o el 25%
    del total) porque en un solo-GPU la tarjeta pinta la pantalla; quien tenga una GPU
    dedicada solo a inferencia puede bajarlo (incluso a 0)."""
    env = os.environ.get("INFERBENCH_GPU_RESERVE_GB")
    if env is not None:
        try:
            return max(0.0, float(env))
        except ValueError:
            pass
    return round(max(2.0, total_gb * 0.25), 1)


def ram_libre_gb() -> float:
    """RAM que se puede ocupar AHORA sin mandar otros programas al disco."""
    return psutil.virtual_memory().available / (1024**3)


def native_vram_budget_gb() -> float:
    """VRAM que un motor NATIVO (llama.cpp) puede ocupar AHORA MISMO sin reventar.

    Los motores Docker se planifican con `safe_gpu_fraction()`, que parte de la VRAM libre;
    el plan de llama.cpp nativo, en cambio, se calculaba contra la VRAM **total** de la
    tarjeta. MEDIDO el 2026-08-19 en una 3070 de 8 GB con el escritorio ocupando 2,4 GB:
    para `llama-3.1-8b` Q4_K_M el plan salió ctx 23552 con las 33 capas en GPU, o sea
    4,4 GB de pesos + 2,9 GB de KV = 7,3 GB sobre 5,7 GB libres. `llama-server` murió con
    `CUDA error: out of memory` y el benchmark se perdió entero.

    Aquí se parte de la VRAM **libre** (que ya descuenta lo que gasta el escritorio, así
    que NO se le resta además `gpu_display_reserve_gb`: sería contarlo dos veces) menos un
    margen pequeño para el contexto de CUDA y para que el escritorio pueda crecer un poco
    mientras corre el benchmark. Ajustable con `INFERBENCH_NATIVE_VRAM_MARGIN_GB`.

    Devuelve 0.0 si no hay NVIDIA/pynvml detectable: en ese caso el llamante debe seguir
    planificando como antes, porque aquí no hay medida en la que basarse.
    """
    free, total = gpu_memory_gb()
    if total <= 0:
        return 0.0
    margen = NATIVE_MARGIN_GB
    env = os.environ.get("INFERBENCH_NATIVE_VRAM_MARGIN_GB")
    if env is not None:
        try:
            margen = max(0.0, float(env))
        except ValueError:
            pass
    # El motor necesita su margen en cada una de las tarjetas.
    extra = sum(max(0.0, m.free / (1024**3) - margen) for m in _nvml_extra_mem())
    return round(max(0.0, min(free, total) - margen) + extra, 2)


def safe_gpu_fraction() -> float:
    """Fracción MÁXIMA de VRAM total que un motor Docker puede pedir sin saturar la pantalla.

    Calculada desde la VRAM LIBRE actual menos la reserva de display. Devuelve 0.0 si no
    cabe nada de forma segura (la GPU está demasiado ocupada o es demasiado pequeña) → en
    ese caso NO se debe arrancar el motor. Sin GPU NVIDIA detectable, devuelve 0.85 (no
    aplica el tope; el motor fallará por su cuenta si no hay GPU)."""
    free, total = gpu_memory_gb()
    if total <= 0:
        return 0.85
    usable = min(free, total) - gpu_display_reserve_gb(total)
    if usable <= 0.5:
        return 0.0
    return round(max(0.1, min(0.85, usable / total)), 2)


def capped_gpu_fraction(requested: float | str | None = None) -> float:
    """Fracción de VRAM a pasar a un motor Docker: la pedida ACOTADA al tope seguro
    (`min`). Punto único de la lógica de capado (la usan vLLM/SGLang/TGI) para que la
    invariante de seguridad esté en un solo sitio. NUNCA devuelve más que lo seguro:
    el suelo de 0.1 solo se aplica si lo seguro lo permite (si `safe < 0.1` el guard de
    `_start_docker` ya aborta el arranque; aquí no inflamos por encima de lo seguro)."""
    safe = safe_gpu_fraction()
    want = safe
    if requested is not None and requested != "":
        try:
            want = min(float(requested), safe)
        except (TypeError, ValueError):
            want = safe
    return round(min(safe, max(0.1, want)) if safe >= 0.1 else safe, 2)
