"""El plan de memoria no puede repartir dos veces la misma VRAM (ni la misma RAM).

Fallo reproducido: con 8 GB, qwen3-30b-a3b Q4_K_M salía `--n-cpu-moe 28` de 48 capas y
47104 tokens de contexto, unos 12,4 GB. El offload dejaba expertos en GPU hasta el 85 % de
la VRAM total y el contexto se calculaba como si no hubiera ninguno.
"""

from __future__ import annotations

import asyncio
import sys
import threading
import types

import api.optimize as api_optimize
import psutil
import pytest
from core import compat, hardware, optimizer
from core.hardware import CPUInfo, GPUInfo, HardwareInfo
from core.models_catalog import get_model, load_models

_MOES = [m for m in load_models() if m.is_moe]
_PRESUPUESTOS = [4.0, 5.7, 8.0, 12.0, 24.0]
_CPU = CPUInfo(name="test", arch="x86_64", physical_cores=8, logical_cores=16)


def _hw(vram: float, ram: float = 32.0, vendor: str = "nvidia") -> HardwareInfo:
    return HardwareInfo(
        os="Test",
        os_version="0",
        cpu=_CPU,
        ram_gb=ram,
        ram_available_gb=ram,
        gpus=[GPUInfo(vendor=vendor, name="GPU", vram_gb=vram)] if vram else [],
        primary_vram_gb=vram,
    )


def _snap(vram: float, ram: float = 64.0) -> compat.HardwareSnapshot:
    return compat.HardwareSnapshot(vram_gb=vram, ram_gb=ram)


def _huella_gpu(model, quant: str, ctx: int, ngl: int, moe: int | None, factor_kv: float) -> float:
    """GB en GPU, capa a capa y sin usar las fórmulas del planificador.

    llama.cpp sube las ÚLTIMAS `ngl` capas y deja en CPU los expertos de las PRIMERAS `moe`.
    """
    n = model.n_layer
    peso_capa = compat.get_model_size_gb(model, quant) / n
    kv_capa = ctx * compat.kv_per_token_mb_f16(model) * factor_kv / 1024 / n
    activo = model.active_b / model.params_b
    total = 0.0
    for capa in range(max(0, n - ngl), n):
        con_expertos = capa >= (moe or 0)
        total += kv_capa + peso_capa * (1.0 if con_expertos else activo)
    return total


# --- 1. MoE ----------------------------------------------------------------------------


@pytest.mark.parametrize("presupuesto", _PRESUPUESTOS)
@pytest.mark.parametrize("quant", ["Q8_0", "Q5_K_M", "Q4_K_M", "Q2_K"])
@pytest.mark.parametrize("modelo", _MOES, ids=lambda m: m.id)
def test_el_plan_moe_cabe_en_el_presupuesto(modelo, quant, presupuesto):
    # Con la tarjeta más grande que el presupuesto, que es el caso real (escritorio abierto).
    snap = _snap(32.0)
    # También con el offload estimado SIN presupuesto: el plan tiene que cuadrar igual.
    offloads = {
        optimizer._estimate_moe_offload(modelo, snap, quant, vram_budget_gb=presupuesto),
        optimizer._estimate_moe_offload(modelo, snap, quant),
    }
    for moe in offloads:
        for kv_k, kv_v in (("f16", "f16"), ("q4_0", "f16"), ("q4_0", "q4_0")):
            ctx, ngl, _ = optimizer.plan_llamacpp_run(
                modelo,
                snap,
                quant=quant,
                kv_k=kv_k,
                kv_v=kv_v,
                moe_offload=moe,
                vram_budget_gb=presupuesto,
            )
            factor = (compat.KV_FACTOR[kv_k] + compat.KV_FACTOR[kv_v]) / 2
            huella = _huella_gpu(modelo, quant, ctx, ngl, moe, factor)
            assert huella <= presupuesto, f"moe={moe} ctx={ctx} ngl={ngl}: {huella:.1f} GB"


def test_el_caso_reproducido_aprovecha_la_gpu_sin_pasarse():
    m = get_model("qwen3-30b-a3b")
    snap = _snap(8.0, 32.0)
    moe = optimizer._estimate_moe_offload(m, snap, "Q4_K_M", vram_budget_gb=8.0)
    ctx, ngl, modo = optimizer.plan_llamacpp_run(
        m, snap, quant="Q4_K_M", moe_offload=moe, vram_budget_gb=8.0
    )
    assert (ngl, modo) == (999, "moe")
    assert ctx >= optimizer.MOE_CONTEXT_RESERVE
    # Mandar todo a CPU también «cabría», pero desaprovecharía la tarjeta.
    assert moe < m.n_layer
    assert 6.0 < _huella_gpu(m, "Q4_K_M", ctx, ngl, moe, 1.0) <= 8.0


def test_menos_vram_libre_manda_mas_expertos_a_cpu():
    m = get_model("qwen3-30b-a3b")
    snap = _snap(12.0)
    total = optimizer._estimate_moe_offload(m, snap, "Q4_K_M")
    libre = optimizer._estimate_moe_offload(m, snap, "Q4_K_M", vram_budget_gb=6.0)
    assert libre > total
    # Y un contexto fijado más grande también, porque su KV ocupa.
    largo = optimizer._estimate_moe_offload(m, snap, "Q4_K_M", context_len=65536)
    assert largo > total


def test_un_moe_que_cabe_entero_no_descarga_nada():
    m = get_model("granite-3.1-3b-a800m")
    assert optimizer._estimate_moe_offload(m, _snap(24.0), "Q8_0") is None


@pytest.mark.parametrize("vram", _PRESUPUESTOS)
@pytest.mark.parametrize("modelo", _MOES, ids=lambda m: m.id)
def test_la_config_optima_de_un_moe_cabe_en_la_tarjeta(modelo, vram):
    cfg = optimizer.get_optimal_config("llamacpp", modelo.id, hw=_hw(vram, 64.0))
    if not cfg.feasible:
        return
    huella = _huella_gpu(
        modelo,
        cfg.quant,
        cfg.context_len,
        cfg.flags["ngl"],
        cfg.moe_offload,
        compat.KV_FACTOR[cfg.kv_cache],
    )
    assert huella <= vram


def test_ok_significa_todas_las_capas_en_gpu():
    """El contexto máximo usaba menos margen que el reparto: «ok» pero con capas en CPU."""
    for m in load_models():
        for vram in (6.0, 8.0, 12.0, 24.0):
            cfg = optimizer.get_optimal_config("llamacpp", m.id, hw=_hw(vram))
            if cfg.status == "ok" and cfg.context_len > 2048:
                assert cfg.flags["ngl"] == 999, f"{m.id} con {vram} GB: {cfg}"


# --- 2. Contexto fijado por el usuario -------------------------------------------------


def test_fijar_el_contexto_recalcula_las_capas():
    m = get_model("llama-3.1-8b")
    ctx, ngl, modo = optimizer.ngl_for_context(
        m, _snap(8.0), quant="Q4_K_M", kv_k="f16", kv_v="f16", ctx=32768, vram_budget_gb=7.0
    )
    assert ctx == 32768 and modo == "partial"
    assert 21 <= ngl <= 25
    assert _huella_gpu(m, "Q4_K_M", ctx, ngl, None, 1.0) <= 7.0


def test_ngl_for_context_acota_a_la_ventana_y_respeta_la_kv():
    m = get_model("llama-3.1-8b")
    comun = {"quant": "Q4_K_M", "vram_budget_gb": 7.0}
    ctx, _, _ = optimizer.ngl_for_context(m, _snap(8.0), kv_k="f16", kv_v="f16", ctx=10**9, **comun)
    assert ctx == m.max_ctx
    # Con la KV en RAM el contexto ya no quita capas.
    _, ngl, modo = optimizer.ngl_for_context(
        m, _snap(8.0), kv_k="f16", kv_v="f16", ctx=32768, kv_in_ram=True, **comun
    )
    assert (ngl, modo) == (999, "all")
    # Cuentan K y V, no solo K.
    _, mixta, _ = optimizer.ngl_for_context(
        m, _snap(8.0), kv_k="q4_0", kv_v="f16", ctx=32768, **comun
    )
    _, ambas, _ = optimizer.ngl_for_context(
        m, _snap(8.0), kv_k="q4_0", kv_v="q4_0", ctx=32768, **comun
    )
    assert mixta < ambas


# --- 3. MoE sin RAM suficiente ---------------------------------------------------------


def test_un_moe_que_no_cabe_en_ram_no_es_ejecutable():
    m = get_model("phi-3.5-moe")  # Q8_0: 41,9 GB

    def estado(ram: float, kv_in_ram: bool) -> str:
        return optimizer._fit_status_kv(
            m, _snap(8.0, ram), "Q8_0", 4096, 1.0, kv_in_ram, "llamacpp"
        )

    for kv_in_ram in (False, True):
        assert estado(16.0, kv_in_ram) == "fail"
        assert estado(64.0, kv_in_ram) == "moe"


# --- 4. Candidatas de cuantización para servir -----------------------------------------


@pytest.mark.parametrize("vram", [6.0, 8.0, 24.0])
@pytest.mark.parametrize("model_id", ["llama-3.1-8b", "qwen3-30b-a3b", "llama-3.3-70b"])
def test_la_primera_candidata_es_la_recomendada(model_id, vram):
    hw = _hw(vram, 64.0)
    recomendada = optimizer.get_optimal_config(
        "llamacpp", model_id, hw, quant_floor=optimizer.QUALITY_FLOOR["llamacpp"]
    )
    candidatas = optimizer.quant_candidates("llamacpp", model_id, hw)
    assert recomendada.feasible
    assert candidatas[0] == recomendada


def test_repartido_con_la_ram_se_propone_la_version_ligera():
    # Las cuatro versiones de Q8_0 a Q4_K_M salen «partial»: con más peso, menos capas en GPU.
    piso = optimizer.QUALITY_FLOOR["llamacpp"]
    cfg = optimizer.get_optimal_config("llamacpp", "mistral-nemo-12b", _hw(8.0), quant_floor=piso)
    assert (cfg.status, cfg.quant) == ("partial", "Q4_K_M")


def test_las_candidatas_bajo_el_piso_van_al_final():
    candidatas = [
        c.quant for c in optimizer.quant_candidates("llamacpp", "llama-3.3-70b", _hw(8.0, 64.0))
    ]
    assert len(candidatas) == len(set(candidatas))
    sobre = set(optimizer.quants_above_floor("llamacpp", "Q4_K_M"))
    marcas = [q not in sobre for q in candidatas]
    assert marcas == sorted(marcas)
    assert not marcas[0] and marcas[-1]


# --- 5. Memoria unificada y varias GPU -------------------------------------------------


@pytest.fixture
def deteccion_limpia():
    hardware._detect_static.cache_clear()
    yield
    hardware._detect_static.cache_clear()


def test_en_un_mac_la_vram_es_una_parte_de_la_ram(monkeypatch):
    monkeypatch.setattr(hardware.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(hardware.platform, "machine", lambda: "arm64")
    monkeypatch.setattr(
        hardware.subprocess,
        "run",
        lambda *a, **k: types.SimpleNamespace(returncode=0, stdout="Chipset Model: Apple M3\n"),
    )
    gpu = hardware._detect_apple()[0]
    ram = psutil.virtual_memory().total / 1024**3
    assert gpu.name == "Apple M3"
    assert gpu.vram_gb == pytest.approx(ram * 0.7, abs=0.01)


def test_la_memoria_unificada_no_se_suma_dos_veces():
    m = get_model("llama-3.3-70b")  # Q4_K_M: unos 39 GB
    opts = compat.EngineOpts(quant="Q4_K_M", context_len=4096)

    def estado(hw: HardwareInfo) -> str:
        snap = compat.HardwareSnapshot.from_hardware(hw)
        return compat.check_compat(m, snap, opts, engine_id="llamacpp", is_api=False)

    # 22,4 + 32 GB dan de sobra en un PC; en un Mac de 32 GB no hay más que 32 GB.
    assert estado(_hw(22.4, 32.0)) == "partial"
    assert estado(_hw(22.4, 32.0, "apple")) not in {"ok", "partial", "cpu", "moe"}
    assert compat.HardwareSnapshot.from_hardware(_hw(22.4, 32.0, "apple")).capacity_gb(
        0.8
    ) == pytest.approx(25.6)


def test_los_veredictos_descuentan_lo_que_se_queda_la_pantalla(monkeypatch):
    monkeypatch.delenv("INFERBENCH_GPU_RESERVE_GB", raising=False)
    hw = _hw(8.0)
    snap = compat.HardwareSnapshot.from_hardware(hw)
    assert hw.usable_vram_gb == snap.vram_gb == 6.0
    # Un 12B pide unos 7,6 GB: en una tarjeta de 8 GB arranca con capas fuera de ella.
    opts = compat.EngineOpts(quant="Q4_K_M", kv_cache="q8_0", context_len=4096)
    nemo = get_model("mistral-nemo-12b")
    assert compat.check_compat(nemo, snap, opts, engine_id="llamacpp", is_api=False) == "partial"
    # El arranque se planifica con la tarjeta entera, acotada a la VRAM libre medida.
    assert compat.HardwareSnapshot.from_hardware(hw, reserve_display=False).vram_gb == 8.0
    # Sin gráfica, o con memoria unificada, no hay nada que descontar.
    assert _hw(0.0).usable_vram_gb == 0.0
    assert _hw(22.4, 32.0, "apple").usable_vram_gb == 22.4
    monkeypatch.setenv("INFERBENCH_GPU_RESERVE_GB", "0")
    assert hw.usable_vram_gb == 8.0


class _FakeNvml(types.ModuleType):
    """Dos NVIDIA: la 0 pequeña y casi vacía, la 1 grande y medio ocupada."""

    _MEM = {0: (6, 5), 1: (24, 10)}

    def __init__(self):
        super().__init__("pynvml")

    def nvmlInit(self): ...
    def nvmlShutdown(self): ...

    def nvmlDeviceGetCount(self):
        return 2

    def nvmlSystemGetDriverVersion(self):
        return "1.0"

    def nvmlDeviceGetHandleByIndex(self, i):
        return i

    def nvmlDeviceGetName(self, h):
        return f"GPU{h}"

    def nvmlDeviceGetMemoryInfo(self, h):
        total, libre = (gb * 1024**3 for gb in self._MEM[h])
        return types.SimpleNamespace(total=total, free=libre, used=total - libre)


def test_con_varias_nvidia_manda_la_mayor_y_se_mide_esa(monkeypatch, deteccion_limpia):
    monkeypatch.setitem(sys.modules, "pynvml", _FakeNvml())
    monkeypatch.setattr(hardware, "_nvml", {"handle": None, "dead": False})
    monkeypatch.setattr(hardware, "_detect_amd", lambda: [])
    monkeypatch.setattr(hardware, "_detect_apple", lambda: [])

    hw = hardware.detect_hardware()
    assert hw.primary_vram_gb == 24.0
    assert [g.index for g in hw.gpus] == [1, 0]  # la UI enseña gpus[0]
    assert hardware.gpu_memory_gb() == (10.0, 24.0)
    # El motor reparte el modelo: lo ocupado y lo libre cuentan en las dos.
    assert hardware.gpu_used_gb() == 14.0 + 1.0
    assert hardware.native_vram_budget_gb() == pytest.approx(10 - 0.8 + 5 - 0.8)


def test_una_amd_mayor_no_desplaza_a_la_nvidia():
    """Los motores van con CUDA: planificar con la VRAM de la AMD no serviría de nada."""
    amd = GPUInfo(vendor="amd", name="AMD", vram_gb=24.0)
    nvidia = GPUInfo(vendor="nvidia", name="NVIDIA", vram_gb=8.0)
    assert hardware._primary_gpu([amd, nvidia]) is nvidia
    assert hardware._primary_gpu([amd]) is amd
    assert hardware._primary_gpu([]) is None


# --- 10. Lo lento, fuera del event loop ------------------------------------------------


def test_los_endpoints_de_optimize_calculan_en_un_hilo(monkeypatch):
    hilos: dict[str, set[int]] = {"docker": set(), "config": set()}
    original = api_optimize.get_optimal_config

    def listo(*_a):
        hilos["docker"].add(threading.get_ident())
        return False

    def config(*a, **k):
        hilos["config"].add(threading.get_ident())
        return original(*a, **k)

    async def existe(*_a):
        return True

    monkeypatch.setattr(api_optimize, "_runtime_ready", listo)
    monkeypatch.setattr(api_optimize, "get_optimal_config", config)
    monkeypatch.setattr(api_optimize, "detect_hardware", lambda: _hw(8.0))
    for red in ("quant_published", "hf_repo_exists", "ollama_model_exists"):
        monkeypatch.setattr(api_optimize, red, existe)

    async def todo() -> int:
        recs = await api_optimize.model_engines(model_id="llama-3.2-1b")
        assert {r.engine_id for r in recs} >= {"llamacpp", "vllm"}
        assert await api_optimize.recommendations(top=3, quality_floor=True)
        return threading.get_ident()

    loop = asyncio.run(todo())
    for nombre, vistos in hilos.items():
        assert vistos and loop not in vistos, f"{nombre} corre en el event loop"
