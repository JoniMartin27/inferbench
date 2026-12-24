"""Tests de core/optimizer.py: config óptima y modelos por compresión (hardware sintético)."""

import pytest
from core import compat, optimizer
from core.hardware import CPUInfo, GPUInfo, HardwareInfo
from core.models_catalog import get_model


def _hw(vram_gb: float, ram_gb: float = 32.0) -> HardwareInfo:
    return HardwareInfo(
        os="Test",
        os_version="0",
        ram_gb=ram_gb,
        ram_available_gb=ram_gb * 0.8,
        cpu=CPUInfo(name="Test CPU", arch="x86_64", physical_cores=8, logical_cores=16),
        gpus=[GPUInfo(vendor="nvidia", name="Test GPU", vram_gb=vram_gb)] if vram_gb else [],
        primary_vram_gb=vram_gb,
    )


def test_optimal_config_feasible_small_model_big_gpu():
    cfg = optimizer.get_optimal_config("llamacpp", "llama-3.2-1b", hw=_hw(24.0))
    assert cfg.feasible
    assert cfg.status in {"ok", "moe", "partial", "cpu", "disk"}
    assert cfg.quant
    assert cfg.kv_cache
    assert cfg.context_len >= 2048


def test_optimal_config_unknown_model():
    cfg = optimizer.get_optimal_config("llamacpp", "no-existe", hw=_hw(24.0))
    assert not cfg.feasible
    assert cfg.status == "fail"


def test_optimal_config_api_engine():
    cfg = optimizer.get_optimal_config("openai", "llama-3.2-1b", hw=_hw(0.0))
    assert cfg.feasible
    assert cfg.status == "api"


def test_optimal_config_moe_offload_scales_with_chosen_quant():
    # Regresión: --n-cpu-moe se estimaba UNA vez con el quant por defecto (Q4_K_M) y
    # se reusaba para todos los quants probados en el bucle (Q8_0, Q6_K, ...). Un
    # Q8_0 ocupa ~2x un Q4_K_M y necesita más capas offloaded a CPU; reusar el valor
    # de Q4_K_M para un Q8_0 subestima el offload necesario -> riesgo de OOM real.
    m = get_model("qwen3-30b-a3b")
    assert m is not None and m.is_moe
    hw = _hw(8.0)
    snap = compat.HardwareSnapshot.from_hardware(hw)

    off_q4 = optimizer._estimate_moe_offload(m, snap, "Q4_K_M")
    off_q8 = optimizer._estimate_moe_offload(m, snap, "Q8_0")
    assert off_q8 > off_q4  # Q8_0 exige offloadear más capas que Q4_K_M

    # Con 8GB de VRAM el optimizer elige Q8_0 (mayor calidad que cabe) -> el offload
    # usado DEBE ser el estimado para Q8_0, no el de Q4_K_M reusado del cálculo previo.
    cfg = optimizer.get_optimal_config("llamacpp", "qwen3-30b-a3b", hw=hw)
    assert cfg.feasible
    assert cfg.quant == "Q8_0"
    assert cfg.moe_offload == off_q8
    assert cfg.moe_offload != off_q4


def test_by_compression_structure_and_monotonicity():
    rows = optimizer.most_powerful_per_compression(hw=_hw(8.0), context_len=8192)
    assert len(rows) == 5
    presets = [r["preset"] for r in rows]
    assert presets == ["quality", "balanced", "compressed", "aggressive", "extreme"]
    for r in rows:
        assert {"label", "kv_factor", "top_full_gpu", "top_runnable"} <= set(r)
    # Comprimir libera VRAM: el modelo 100% GPU del modo agresivo no es más pequeño
    # que el del modo calidad (a igualdad de contexto).
    q = rows[0]["top_full_gpu"]
    aggr = rows[3]["top_full_gpu"]
    if q and aggr:
        assert aggr["params_b"] >= q["params_b"]


def test_by_compression_more_context_shrinks_or_equal_top():
    """A más contexto, el top 100% GPU del modo Calidad (KV f16) no crece."""
    small = optimizer.most_powerful_per_compression(hw=_hw(8.0), context_len=4096)[0][
        "top_full_gpu"
    ]
    big = optimizer.most_powerful_per_compression(hw=_hw(8.0), context_len=32768)[0]["top_full_gpu"]
    if small and big:
        assert big["params_b"] <= small["params_b"]


# ---- plan_llamacpp_run: ctx/ngl para los parámetros REALES del run ----

_SNAP = compat.HardwareSnapshot(vram_gb=8.0, ram_gb=32.0)


def test_plan_dimensiona_para_el_quant_real():
    # Un quant más grande (Q8_0) deja MENOS capas en GPU que uno pequeño (Q4_K_M).
    m = get_model("llama-3-8b")
    _, ngl_q4, _ = optimizer.plan_llamacpp_run(m, _SNAP, quant="Q4_K_M", kv_k="q8_0", kv_v="q8_0")
    _, ngl_q8, _ = optimizer.plan_llamacpp_run(m, _SNAP, quant="Q8_0", kv_k="q8_0", kv_v="q8_0")
    assert ngl_q8 <= ngl_q4


def test_plan_compresion_kv_da_mas_contexto():
    # Comprimir la KV (q4_0 vs f16) permite MÁS contexto a igualdad de quant.
    m = get_model("llama-3-8b")
    ctx_f16, _, _ = optimizer.plan_llamacpp_run(m, _SNAP, quant="Q4_K_M", kv_k="f16", kv_v="f16")
    ctx_q4, _, _ = optimizer.plan_llamacpp_run(m, _SNAP, quant="Q4_K_M", kv_k="q4_0", kv_v="q4_0")
    assert ctx_q4 >= ctx_f16


def test_plan_kv_en_ram_da_mas_contexto():
    # --no-kv-offload mueve la KV a RAM → libera VRAM → más contexto que con KV en VRAM.
    m = get_model("llama-3-8b")
    ctx_vram, _, _ = optimizer.plan_llamacpp_run(m, _SNAP, quant="Q6_K", kv_k="q4_0", kv_v="q4_0")
    ctx_ram, _, _ = optimizer.plan_llamacpp_run(
        m, _SNAP, quant="Q6_K", kv_k="q4_0", kv_v="q4_0", kv_in_ram=True
    )
    assert ctx_ram >= ctx_vram


def test_plan_contexto_dentro_de_limites():
    m = get_model("llama-3.2-1b")
    ctx, ngl, mode = optimizer.plan_llamacpp_run(m, _SNAP, quant="Q4_K_M", kv_k="f16", kv_v="f16")
    assert ctx >= 2048 and ctx <= m.max_ctx
    assert ngl >= 0 and mode in {"all", "partial", "moe"}


# ---- Contexto automático de un denso que no cabe entero en la gráfica ----

_TOPE = optimizer.DENSE_PARTIAL_CONTEXT


@pytest.mark.parametrize(
    ("model_id", "quant"),
    [("mistral-nemo-12b", "Q4_K_M"), ("qwen2.5-32b", "Q4_K_M"), ("llama-3.1-8b", "Q8_0")],
)
def test_denso_repartido_no_llena_la_ram_de_contexto(model_id, quant):
    m = get_model(model_id)
    snap = compat.HardwareSnapshot(vram_gb=6.0, ram_gb=32.0)
    ctx, ngl, modo = optimizer.plan_llamacpp_run(m, snap, quant=quant)
    assert (ctx, modo) == (_TOPE, "partial")
    # Las mismas capas que si alguien pidiera ese contexto, y más que llenando la RAM.
    comun = dict(quant=quant, kv_k="f16", kv_v="f16", vram_budget_gb=None)
    assert ngl == optimizer.ngl_for_context(m, snap, ctx=_TOPE, **comun)[1]
    assert ngl > optimizer.ngl_for_context(m, snap, ctx=32768, **comun)[1]


def test_la_ficha_ensena_el_contexto_acotado():
    # El caso visto: 131072 tokens, 27 GB en total y 7 de 40 capas en una 3070.
    piso = optimizer.QUALITY_FLOOR["llamacpp"]
    cfg = optimizer.get_optimal_config("llamacpp", "mistral-nemo-12b", _hw(8.0), quant_floor=piso)
    assert (cfg.status, cfg.quant, cfg.context_len) == ("partial", "Q4_K_M", _TOPE)
    assert cfg.estimated_total_gb < 12
    assert cfg.flags["ngl"] > 20
    assert any("menos capas" in linea for linea in cfg.rationale)


def test_el_tope_es_solo_de_los_motores_que_reparten_capas():
    ollama = optimizer.get_optimal_config("ollama", "qwen2.5-32b", _hw(8.0))
    assert ollama.context_len == _TOPE
    vllm = optimizer.get_optimal_config("vllm", "mistral-nemo-12b", _hw(8.0))
    assert vllm.context_len > _TOPE


@pytest.mark.parametrize("ctx", [4096, 32768, 131072])
def test_el_contexto_pedido_a_mano_se_respeta(monkeypatch, ctx):
    monkeypatch.setattr(optimizer, "native_vram_budget_gb", lambda: 4.7)
    m = get_model("mistral-nemo-12b")
    comun = dict(quant="Q4_K_M", kv_k="f16", kv_v="f16")
    assert optimizer.plan_launch(m, _hw(8.0), ctx=ctx, **comun).ctx == ctx
    assert optimizer.plan_launch(m, _hw(8.0), **comun).ctx == _TOPE


def test_el_tope_no_toca_a_los_que_caben_ni_a_la_kv_en_ram_ni_a_la_cpu():
    m = get_model("llama-3.1-8b")
    cabe = compat.HardwareSnapshot(vram_gb=24.0, ram_gb=32.0)
    assert optimizer.plan_llamacpp_run(m, cabe, quant="Q4_K_M")[0] > _TOPE
    justa = compat.HardwareSnapshot(vram_gb=4.0, ram_gb=32.0)
    assert optimizer.plan_llamacpp_run(m, justa, quant="Q4_K_M", kv_in_ram=True)[0] > _TOPE
    sin_grafica = compat.HardwareSnapshot(vram_gb=0.0, ram_gb=32.0)
    assert optimizer.plan_llamacpp_run(m, sin_grafica, quant="Q4_K_M")[0] > _TOPE


@pytest.mark.parametrize("libre", [0.5, 1.0, 1.4])
def test_sin_sitio_para_mas_capas_no_se_recorta_el_contexto(monkeypatch, libre):
    # Otro programa ocupa la gráfica: con 8192 tokens tampoco entraría ninguna capa.
    monkeypatch.setattr(optimizer, "native_vram_budget_gb", lambda: libre)
    m = get_model("qwen2.5-7b")
    plan = optimizer.plan_launch(m, _hw(8.0), quant="Q4_K_M", kv_k="f16", kv_v="f16")
    assert plan.ngl == 0
    assert plan.ctx > _TOPE


@pytest.mark.parametrize("vram", [1.0, 3.0, 4.0, 6.0, 8.0])
def test_la_ficha_solo_habla_de_capas_si_se_ganan(vram):
    for model_id in ("qwen2.5-7b", "qwen2.5-32b", "mistral-nemo-12b"):
        m = get_model(model_id)
        hw = _hw(vram)
        snap = compat.HardwareSnapshot.from_hardware(hw)
        cfg = optimizer.get_optimal_config("llamacpp", model_id, hw, quants=["Q4_K_M"])
        if not any("menos capas" in linea for linea in cfg.rationale):
            continue
        opts = compat.EngineOpts(quant="Q4_K_M", kv_cache=cfg.kv_cache, context_len=4096)
        cabe = compat.compute_max_context(m, snap, opts, engine_id="llamacpp", is_api=False)
        sin_tope, _ = optimizer.compute_optimal_ngl(m, snap, "Q4_K_M", cfg.kv_cache, cabe)
        assert cfg.flags["ngl"] > sin_tope


def test_el_tope_no_cambia_el_reparto_de_los_moe(monkeypatch):
    m = get_model("qwen3-30b-a3b")
    snap = compat.HardwareSnapshot(vram_gb=8.0, ram_gb=64.0)
    moe = optimizer._estimate_moe_offload(m, snap, "Q4_K_M")
    plan = optimizer.plan_llamacpp_run(m, snap, quant="Q4_K_M", moe_offload=moe)
    cfg = optimizer.get_optimal_config("llamacpp", m.id, _hw(8.0, 64.0))
    assert plan[0] > _TOPE  # si el tope alcanzara a los MoE, saldría 8192
    monkeypatch.setattr(optimizer, "DENSE_PARTIAL_CONTEXT", 1024)
    assert optimizer.plan_llamacpp_run(m, snap, quant="Q4_K_M", moe_offload=moe) == plan
    assert optimizer.get_optimal_config("llamacpp", m.id, _hw(8.0, 64.0)) == cfg


def test_el_tope_no_agranda_la_ventana_del_modelo():
    m = get_model("mistral-nemo-12b").model_copy(update={"max_ctx": 4096})
    snap = compat.HardwareSnapshot(vram_gb=6.0, ram_gb=32.0)
    assert optimizer.plan_llamacpp_run(m, snap, quant="Q4_K_M")[0] == 4096


# ---- Contexto automático con otro programa ocupando la gráfica y la RAM ----


def _plan_ocupado(monkeypatch, *, vram, ram, model_id="yi-coder-9b", quant="Q4_K_M", **kw):
    monkeypatch.setattr(optimizer, "native_vram_budget_gb", lambda: vram)
    monkeypatch.setattr(optimizer, "ram_libre_gb", lambda: ram)
    comun = dict(quant=quant, kv_k="q8_0", kv_v="q8_0") | kw
    return optimizer.plan_launch(get_model(model_id), _hw(8.0, 32.0), **comun)


def _ram_gb(plan, model_id="yi-coder-9b", quant="Q4_K_M"):
    m = get_model(model_id)
    kv = plan.ctx * compat.get_kv_per_token_gb(m, "q8_0")
    return (compat.get_model_size_gb(m, quant) + kv) * (1 - min(plan.ngl, m.n_layer) / m.n_layer)


@pytest.mark.parametrize("ram", [10.0, 11.0, 14.0])
def test_con_la_grafica_ocupada_el_plan_cabe_en_la_ram_libre(monkeypatch, ram):
    # El caso visto: 131072 tokens, 11 GB para la RAM con unos 11 libres.
    plan = _plan_ocupado(monkeypatch, vram=1.4, ram=ram)
    assert plan.ngl == 0
    assert _TOPE < plan.ctx < 131072
    assert ram * 0.6 < _ram_gb(plan) <= ram * 0.7


def test_sin_ram_libre_queda_el_contexto_del_prompt_largo(monkeypatch):
    assert _plan_ocupado(monkeypatch, vram=1.4, ram=2.0).ctx == _TOPE
    en_ram = _plan_ocupado(monkeypatch, vram=7.0, ram=0.4, kv_in_ram=True)
    assert (en_ram.ctx, en_ram.ngl) == (_TOPE, 999)


def test_la_ram_libre_no_toca_lo_que_no_va_a_la_ram(monkeypatch):
    justo = _plan_ocupado(monkeypatch, vram=7.0, ram=2.0)
    assert justo == _plan_ocupado(monkeypatch, vram=7.0, ram=64.0)
    assert justo.ngl == 999 and justo.ctx > _TOPE
    assert _plan_ocupado(monkeypatch, vram=1.4, ram=2.0, ctx=65536).ctx == 65536


def test_un_moe_tampoco_llena_la_ram_libre(monkeypatch):
    moe = dict(vram=3.0, model_id="qwen3-30b-a3b")
    holgado = _plan_ocupado(monkeypatch, ram=64.0, **moe)
    justo = _plan_ocupado(monkeypatch, ram=6.0, **moe)
    assert holgado.ctx > _TOPE
    assert justo.ctx == _TOPE
    assert justo.ngl > holgado.ngl, "con menos contexto caben más capas"


@pytest.mark.parametrize(
    ("model_id", "quant", "vram", "ram"),
    [
        ("granite-3.1-3b-a800m", "Q8_0", 0.01, 6.0),  # nada en la gráfica
        ("qwen3-30b-a3b", "Q4_K_M", 5.0, 26.0),  # todas las capas, con los expertos fuera
    ],
)
def test_los_expertos_que_van_a_la_ram_cuentan(monkeypatch, model_id, quant, vram, ram):
    plan = _plan_ocupado(
        monkeypatch, vram=vram, ram=ram, model_id=model_id, quant=quant, kv_in_ram=True
    )
    m = get_model(model_id)
    pesos = compat.get_model_size_gb(m, quant)
    capas = min(plan.ngl, m.n_layer)
    con_expertos = min(capas, m.n_layer - plan.moe_offload)
    activo = m.active_b / m.params_b
    fuera = pesos * (1 - (activo * capas + (1 - activo) * con_expertos) / m.n_layer)
    kv = plan.ctx * compat.get_kv_per_token_gb(m, "q8_0")
    assert _TOPE < plan.ctx
    assert ram * 0.65 < fuera + kv <= ram * 0.7


def test_en_memoria_unificada_no_se_aplica(monkeypatch):
    mac = _hw(16.0, 16.0)
    mac = mac.model_copy(update={"gpus": [mac.gpus[0].model_copy(update={"vendor": "apple"})]})
    monkeypatch.setattr(optimizer, "native_vram_budget_gb", lambda: 0.0)
    monkeypatch.setattr(optimizer, "gpu_memory_gb", lambda: (0.0, 0.0))
    comun = dict(quant="Q4_K_M", kv_k="q8_0", kv_v="q8_0", kv_in_ram=True)
    planes = []
    for libre in (1.0, 64.0):
        monkeypatch.setattr(optimizer, "ram_libre_gb", lambda libre=libre: libre)
        planes.append(optimizer.plan_launch(get_model("yi-coder-9b"), mac, **comun))
    assert planes[0] == planes[1] and planes[0].ctx > _TOPE
