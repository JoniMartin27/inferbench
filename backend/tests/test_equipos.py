"""Equipos que no son «una NVIDIA en Windows»: AMD, Intel, varias gráficas, Linux y Mac con Intel."""

import types

import pytest

from core import binary_manager, compat, hardware, native_runtime, optimizer
from core.hardware import CPUInfo, GPUInfo, HardwareInfo
from core.models_catalog import get_model

_GB = 1024**3


def _hw(*gpus: tuple[str, float], ram: float = 64.0) -> HardwareInfo:
    lista = [
        GPUInfo(vendor=v, name=f"{v} {gb}", vram_gb=gb, index=i) for i, (v, gb) in enumerate(gpus)
    ]
    return HardwareInfo(
        os="Test",
        os_version="0",
        cpu=CPUInfo(name="test", arch="x86_64", physical_cores=8, logical_cores=16),
        ram_gb=ram,
        ram_available_gb=ram,
        gpus=lista,
        primary_vram_gb=lista[0].vram_gb if lista else 0.0,
    )


# --- Varias gráficas ---------------------------------------------------------


def test_varias_graficas_suman_para_quien_reparte_el_modelo():
    hw = _hw(("nvidia", 24.0), ("nvidia", 24.0))
    assert hw.total_vram_gb == 48.0
    # La pantalla se aparta una vez: 24 - 6, y 24 - 1,2 en la otra.
    assert hw.usable_vram_gb == pytest.approx(18.0 + 22.8)
    snap = compat.HardwareSnapshot.from_hardware
    assert snap(hw, "llamacpp").vram_gb == snap(hw, "ollama").vram_gb == hw.usable_vram_gb
    for motor in ("vllm", "sglang", "tgi", "stablediffusion"):
        assert snap(hw, motor).vram_gb == 18.0


def test_con_dos_de_24_gb_un_70b_va_entero_en_las_graficas():
    modelo = get_model("llama-3.3-70b")
    opts = compat.EngineOpts(quant="IQ3_M", context_len=4096)

    def estado(hw: HardwareInfo) -> str:
        snap = compat.HardwareSnapshot.from_hardware(hw, "llamacpp")
        return compat.check_compat(modelo, snap, opts, engine_id="llamacpp", is_api=False)

    assert estado(_hw(("nvidia", 24.0))) == "partial"
    assert estado(_hw(("nvidia", 24.0), ("nvidia", 24.0))) == "ok"


def test_no_se_suman_marcas_distintas_ni_la_memoria_de_un_mac():
    assert _hw(("nvidia", 8.0), ("amd", 16.0)).total_vram_gb == 8.0
    mac = _hw(("apple", 44.8))
    assert mac.total_vram_gb == mac.usable_vram_gb == 44.8
    assert _hw().usable_vram_gb == 0.0


# --- Memoria libre sin NVIDIA ------------------------------------------------


@pytest.mark.parametrize(
    ("vistas", "libre"),
    [
        (None, 12.0),  # el motor no lo dice: lo utilizable, sin la reserva de la pantalla
        ([], 0.01),  # no ve ninguna (falta su driver): todo va a la RAM
        ([(31.0, 30.0), (15.98, 15.0)], 14.2),  # la integrada no cuenta
    ],
)
def test_sin_nvidia_se_planifica_con_lo_que_dice_el_motor(monkeypatch, vistas, libre):
    monkeypatch.setattr(binary_manager, "llamacpp_devices", lambda: vistas)
    monkeypatch.setattr(optimizer, "native_vram_budget_gb", lambda: 0.0)
    monkeypatch.setattr(optimizer, "gpu_memory_gb", lambda: (0.0, 0.0))
    modelo = get_model("llama-3.1-8b")
    plan = optimizer.plan_launch(modelo, _hw(("amd", 16.0)), quant="Q4_K_M", kv_k="f16", kv_v="f16")
    assert plan.vram_budget_gb == pytest.approx(libre)
    assert (plan.ngl == 0) is (vistas == [])


@pytest.mark.parametrize(("reservada", "vista", "libre"), [(96.0, 112.0, 95.2), (4.0, 18.0, 3.2)])
def test_una_integrada_con_memoria_reservada_arranca_en_la_grafica(
    monkeypatch, reservada, vista, libre
):
    """Vulkan suma a la reservada la RAM compartida, y no se parecen en tamaño."""
    monkeypatch.setattr(binary_manager, "llamacpp_devices", lambda: [(vista, vista - 1)])
    monkeypatch.setattr(optimizer, "native_vram_budget_gb", lambda: 0.0)
    monkeypatch.setattr(optimizer, "gpu_memory_gb", lambda: (0.0, 0.0))
    modelo, hw = get_model("llama-3.1-8b"), _hw(("amd", reservada), ram=32.0)
    plan = optimizer.plan_launch(modelo, hw, quant="Q4_K_M", kv_k="f16", kv_v="f16")
    assert plan.vram_budget_gb == pytest.approx(libre)
    assert plan.ngl > 0


def test_los_motores_de_cuda_no_cuentan_con_una_amd():
    snap = compat.HardwareSnapshot.from_hardware
    hw = _hw(("amd", 16.0))
    assert snap(hw, "vllm").vram_gb == snap(hw, "tgi").vram_gb == 0.0
    assert snap(hw, "llamacpp").vram_gb == snap(hw, "stablediffusion").vram_gb == 12.0


def test_en_un_equipo_sin_grafica_no_se_le_pregunta_al_motor(monkeypatch):
    monkeypatch.setattr(binary_manager, "llamacpp_devices", lambda: pytest.fail("no hace falta"))
    assert optimizer._libre_sin_nvidia(_hw()) is None
    assert optimizer._libre_sin_nvidia(_hw(("apple", 20.0))) is None
    assert optimizer._libre_sin_nvidia(_hw(("nvidia", 8.0))) is None


# --- Detección ---------------------------------------------------------------


@pytest.fixture
def solo(monkeypatch):
    """Un sistema a elegir, sin NVIDIA y sin lo que haya de verdad en esta máquina."""
    hardware._detect_static.cache_clear()
    monkeypatch.setattr(hardware, "_detect_nvidia", lambda: [])
    monkeypatch.setattr(hardware.shutil, "which", lambda _: None)

    def poner(sistema: str, maquina: str = "x86_64") -> None:
        monkeypatch.setattr(hardware.platform, "system", lambda: sistema)
        monkeypatch.setattr(hardware.platform, "machine", lambda: maquina)

    yield poner
    hardware._detect_static.cache_clear()


def test_en_windows_se_ven_las_amd_e_intel_dedicadas(monkeypatch, solo):
    solo("Windows")
    clave = "\\Registry\\Machine\\System\\CurrentControlSet\\Control\\Video\\{%s}\\000%d"
    memoria = {"A": 16.0, "B": 0.5, "C": 12.0, "D": 8.0}
    monkeypatch.setattr(
        hardware,
        "_windows_adapters",
        lambda: [
            ("Radeon RX 7800 XT", "PCI\\VEN_1002&DEV_747E", clave % ("A", 0)),
            ("Radeon RX 7800 XT", "PCI\\VEN_1002&DEV_747E", clave % ("A", 1)),  # otra salida
            ("Radeon Graphics", "PCI\\VEN_1002&DEV_164E", clave % ("B", 0)),  # integrada
            ("Intel Arc B580", "PCI\\VEN_8086&DEV_E20B", clave % ("C", 0)),
            ("Microsoft Basic", "ROOT\\BasicDisplay", clave % ("D", 0)),
        ],
    )
    monkeypatch.setattr(
        hardware, "_windows_vram_gb", lambda c: memoria[c.split("{")[1].split("}")[0]]
    )
    hw = hardware.detect_hardware()
    assert [(g.vendor, g.name, g.vram_gb) for g in hw.gpus] == [
        ("amd", "Radeon RX 7800 XT", 16.0),
        ("intel", "Intel Arc B580", 12.0),
    ]
    assert hw.primary_vram_gb == 16.0
    assert hardware.llamacpp_accelerator() == "vulkan"


def test_en_linux_se_leen_del_nucleo_sin_rocm(monkeypatch, solo, tmp_path):
    solo("Linux")
    monkeypatch.setattr(hardware, "_DRM", tmp_path)

    def tarjeta(nombre: str, marca: str, vram: int | None = None, ventana: int = 0) -> None:
        d = tmp_path / nombre / "device"
        d.mkdir(parents=True)
        (d / "vendor").write_text(marca)
        if vram is not None:
            (d / "mem_info_vram_total").write_text(f"{vram}\n")
        with open(d / "resource2", "wb") as f:
            f.truncate(ventana)

    tarjeta("card0", "0x1002\n", vram=512 * 1024**2)  # integrada
    tarjeta("card1", "0x1002\n", vram=24 * _GB)
    tarjeta("card1-DP-1", "0x1002\n", vram=24 * _GB)  # una salida, no otra tarjeta
    tarjeta("card2", "0x8086\n", ventana=256)  # integrada de Intel
    tarjeta("card3", "0x10de\n")  # las NVIDIA van por NVML
    gpus = hardware._detect_static()[1]
    assert [(g.vendor, g.vram_gb) for g in gpus] == [("amd", 24.0)]


def test_una_intel_en_linux_se_mide_por_su_ventana_de_memoria(monkeypatch, solo, tmp_path):
    solo("Linux")
    monkeypatch.setattr(hardware, "_DRM", tmp_path)
    monkeypatch.setattr(hardware, "MIN_DEDICATED_GB", 0.2)
    d = tmp_path / "card0" / "device"
    d.mkdir(parents=True)
    (d / "vendor").write_text("0x8086\n")
    with open(d / "resource2", "wb") as f:
        f.truncate(_GB // 4)
    (gpu,) = hardware._detect_static()[1]
    assert (gpu.vendor, gpu.vram_gb) == ("intel", 0.25)


def test_un_mac_con_intel_no_tiene_memoria_unificada(monkeypatch, solo):
    solo("Darwin", "x86_64")
    r = types.SimpleNamespace(returncode=0, stdout="Chipset Model: AMD Radeon Pro 5500M\n")
    monkeypatch.setattr(hardware.subprocess, "run", lambda *a, **k: r)
    assert hardware.detect_hardware().gpus == []


def test_los_fallos_al_mirar_el_driver_no_tumban_la_deteccion(monkeypatch, solo):
    solo("Windows")
    monkeypatch.setattr(hardware, "_windows_adapters", lambda: 1 / 0)
    assert hardware.detect_hardware().gpus == []


# --- Arranque ----------------------------------------------------------------


def test_en_linux_el_motor_encuentra_las_bibliotecas_de_su_carpeta(monkeypatch, tmp_path):
    exe = tmp_path / "llama-server"
    monkeypatch.setenv("LD_LIBRARY_PATH", "/opt/x")
    monkeypatch.setattr(native_runtime.sys, "platform", "linux")
    ruta = native_runtime.engine_env(exe, {"A": "1"})
    assert ruta["LD_LIBRARY_PATH"].startswith(str(tmp_path)) and ruta["A"] == "1"
    assert ruta["LD_LIBRARY_PATH"].endswith("/opt/x")
    monkeypatch.setattr(native_runtime.sys, "platform", "win32")
    assert native_runtime.engine_env(exe)["LD_LIBRARY_PATH"] == "/opt/x"


@pytest.mark.parametrize("dedicada", [True, False])
def test_una_integrada_grande_solo_cuenta_si_no_hay_dedicada(monkeypatch, solo, dedicada):
    solo("Windows")
    integrada = GPUInfo(vendor="amd", name="AMD Radeon(TM) 8060S Graphics", vram_gb=4.0, index=1)
    rx = GPUInfo(vendor="amd", name="AMD Radeon RX 7800 XT", vram_gb=16.0, index=0)
    monkeypatch.setattr(
        hardware, "_detect_windows", lambda: [rx, integrada] if dedicada else [integrada]
    )
    assert hardware.detect_hardware().gpus == ([rx] if dedicada else [integrada])
