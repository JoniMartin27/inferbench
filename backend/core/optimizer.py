"""Optimizador: dado un (motor, modelo, hardware), elige la mejor cuantización + KV-cache + flags + contexto máximo.

Algoritmo del PROJECT_BRIEF:
1. Recorrer cuantizaciones de mayor a menor calidad
2. La primera que quepa con un contexto mínimo de 4096 → ganadora
3. Calcular contexto máximo automático con esa cuantización
4. Activar todas las flags compatibles (flashAttn, mlock, MoE offload si aplica)
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel

from . import binary_manager, compat
from .hardware import (
    NATIVE_MARGIN_GB,
    HardwareInfo,
    detect_hardware,
    gpu_memory_gb,
    native_vram_budget_gb,
    ram_libre_gb,
)
from .models_catalog import Model, get_model, load_models

# Cuantizaciones por motor (de mayor a menor calidad)
ENGINE_QUANTS: dict[str, list[str]] = {
    "llamacpp": [
        "Q8_0",
        "Q6_K",
        "Q5_K_M",
        "Q4_K_M",
        "IQ4_XS",
        "Q3_K_M",
        "IQ3_M",
        "Q2_K",
        "IQ2_M",
        "IQ2_XS",
        "IQ2_XXS",
        "IQ1_M",
        "IQ1_S",
    ],
    "ollama": ["q8_0", "q6_K", "q5_K_M", "q4_K_M", "q3_K_M", "q2_K"],
    "vllm": ["fp8", "awq", "gptq", "bitsandbytes"],
    "sglang": ["fp8", "awq", "gptq"],
    "tgi": ["fp8", "awq", "gptq", "bitsandbytes", "eetq"],
}

# KV-cache preferida por motor (mejor calidad → mayor compresión)
ENGINE_KV_PREFERENCE: dict[str, list[str]] = {
    "llamacpp": ["f16", "q8_0", "q4_0"],
    "ollama": ["f16", "q8_0"],
    "vllm": ["auto", "fp8"],
    "sglang": ["auto", "fp8_e5m2"],
    "tgi": ["auto", "fp8"],
}

MIN_CONTEXT = 4096

# Contexto para el que se reserva VRAM al repartir los expertos de un MoE. Tiene que dar
# para el prompt de contexto largo del benchmark (~21 KB de texto) más la respuesta.
MOE_CONTEXT_RESERVE = 12288

# Contexto automático de un modelo denso que no cabe entero en la gráfica. Cada capa que se
# queda en ella arrastra su KV: llenar la RAM de contexto expulsa capas. MEDIDO en una 3070
# (qwen2.5-7b Q4_K_M, 3,8 GB de presupuesto): 131072 tokens → 7/28 capas y 6,6 tok/s; 8192 →
# 17/28 y 12 tok/s. No baja de aquí porque el prompt de contexto largo ocupa ~4900 tokens.
DENSE_PARTIAL_CONTEXT = 8192

# Cuantización mínima que se considera «calidad usable» al RECOMENDAR. Es el mismo piso que
# lleva `most_powerful_per_compression`. Nada impide ejecutar por debajo: solo decide qué
# se PRESENTA como recomendado.
QUALITY_FLOOR: dict[str, str] = {"llamacpp": "Q4_K_M", "ollama": "q4_K_M"}

# Orden de preferencia de status: 'ok'/'moe' (todo en GPU) > 'partial' > 'cpu' > 'disk'.
_STATUS_RANK: dict[str, int] = {"ok": 0, "moe": 1, "partial": 2, "cpu": 3, "disk": 4}


class OptimizeRequest(BaseModel):
    engine: str
    model_id: str
    quality_floor: bool = False  # sin bajar de la calidad recomendada


class OptimalConfig(BaseModel):
    engine: str
    model_id: str
    feasible: bool
    status: compat.CompatStatus
    quant: str | None = None
    kv_cache: str | None = None
    context_len: int = 0
    moe_offload: int | None = None
    flags: dict[str, Any] = {}
    rationale: list[str] = []
    estimated_total_gb: float = 0.0


def _is_api(engine_id: str) -> bool:
    return engine_id in {"openai", "anthropic", "openrouter", "nvidia"}


def model_quants(engine_id: str, model: Model | None) -> list[str]:
    """Las versiones entre las que elegir para este modelo, de más a menos calidad.

    De un modelo leído de Hugging Face se saben las que hay publicadas. Las de 16 bits solo se
    proponen si no hay otras: ocupan el doble que Q8_0 y no contestan mejor.
    """
    if engine_id == "llamacpp" and model and model.hf_gguf and model.hf_gguf.files:
        todas = list(model.hf_gguf.files)
        return [q for q in todas if (compat.quant_factor(q) or 0) < 1.9] or todas
    return list(ENGINE_QUANTS.get(engine_id, ENGINE_QUANTS["llamacpp"]))


def quants_above_floor(engine_id: str, floor: str | None, model: Model | None = None) -> list[str]:
    """Las cuantizaciones del motor hasta `floor` incluido (van de mayor a menor calidad).

    `floor=None` devuelve la lista entera. Si `floor` no está en la lista del motor se
    devuelve entera también: es preferible recomendar algo a no recomendar nada por una
    errata en el nombre del quant.
    """
    quants = model_quants(engine_id, model)
    if not floor:
        return quants
    objetivo = floor.lower()
    if model and model.hf_gguf and model.hf_gguf.files:
        # Q4_K_S o Q4_0 están a la altura de Q4_K_M; IQ4_XS y las de 3 bits, no.
        # Si solo se publica muy comprimido, eso es lo que hay: mejor que decir que no cabe.
        return [q for q in quants if (compat.quant_factor(q) or 0) > 0.52] or quants
    for i, q in enumerate(quants):
        if q.lower() == objetivo:
            return list(quants[: i + 1])
    return list(quants)


def get_optimal_config(
    engine_id: str,
    model_id: str,
    hw: HardwareInfo | None = None,
    quant_floor: str | None = None,
    quants: list[str] | None = None,
) -> OptimalConfig:
    """La mejor configuración que cabe.

    `quant_floor` deja fuera las cuantizaciones por debajo de ese piso; `quants` limita la
    búsqueda a una lista concreta (y entonces el piso no se mira).
    """
    model = get_model(model_id)
    if model is None:
        return OptimalConfig(
            engine=engine_id,
            model_id=model_id,
            feasible=False,
            status="fail",
            rationale=[f"Modelo desconocido: {model_id}"],
        )

    if _is_api(engine_id):
        return OptimalConfig(
            engine=engine_id,
            model_id=model_id,
            feasible=True,
            status="api",
            context_len=model.max_ctx,
            rationale=["Motor cloud: solo sampling. Usa max_ctx del modelo."],
        )

    hw = hw or detect_hardware()
    snap = compat.HardwareSnapshot.from_hardware(hw, engine_id)
    if quants is None:
        quants = quants_above_floor(engine_id, quant_floor, model)
    kv_pref = ENGINE_KV_PREFERENCE.get(engine_id, ["f16"])
    piso = QUALITY_FLOOR.get(engine_id)
    if model.hf_gguf and model.hf_gguf.files:
        piso = quants_above_floor(engine_id, piso, model)[-1]

    rationale: list[str] = [f"Hardware: {hw.primary_vram_gb}GB VRAM + {hw.ram_gb}GB RAM"]

    is_moe_llamacpp = model.is_moe and engine_id == "llamacpp"
    if is_moe_llamacpp:
        rationale.append("Modelo MoE detectado: --n-cpu-moe se estima por cuantización")

    best: OptimalConfig | None = None
    for kv in kv_pref:
        for quant in quants:
            # MoE offload candidato estimado para el quant REAL que se está probando.
            # Un Q8_0 ocupa ~2× un Q4_K_M → necesita descargar más capas; estimarlo
            # siempre con Q4_K_M (el default) provocaba OOM a quant alto (ver
            # _estimate_moe_offload).
            moe_candidate = _estimate_moe_offload(model, snap, quant) if is_moe_llamacpp else None
            opts = compat.EngineOpts(
                quant=quant, kv_cache=kv, context_len=MIN_CONTEXT, moe_offload=moe_candidate
            )
            status = compat.check_compat(model, snap, opts, engine_id=engine_id, is_api=False)
            if status in {"ok", "moe", "partial", "cpu", "disk"}:
                cabe_ctx = compat.compute_max_context(
                    model, snap, opts, engine_id=engine_id, is_api=False
                )
                max_ctx = cabe_ctx
                if engine_id in {"llamacpp", "ollama"}:
                    kv_tok = compat.get_kv_per_token_gb(model, kv)
                    max_ctx = _acotar_contexto_denso(model, snap.vram_gb, quant, kv_tok, cabe_ctx)
                total = (
                    compat.get_model_size_gb(model, quant)
                    + max_ctx * compat.get_kv_per_token_gb(model, kv)
                    + compat.OVERHEAD_GB
                )
                # MoE offload aplica también en "disk" (huge MoE paginan desde disco)
                moe_used = moe_candidate if status in {"moe", "disk"} and model.is_moe else None
                # Calcular ngl óptimo para llama.cpp
                flags = _default_flags(engine_id, model, status, snap)
                if engine_id in ("llamacpp",):
                    ngl, mode = compute_optimal_ngl(
                        model,
                        snap,
                        quant,
                        kv,
                        max_ctx,
                        moe_offload=moe_used,
                    )
                    flags["ngl"] = ngl
                    flags["ngl_mode"] = mode

                cfg = OptimalConfig(
                    engine=engine_id,
                    model_id=model_id,
                    feasible=True,
                    status=status,
                    quant=quant,
                    kv_cache=kv,
                    context_len=max_ctx,
                    moe_offload=moe_used,
                    flags=flags,
                    rationale=rationale
                    + (
                        [f"MoE offload --n-cpu-moe={moe_used} (estimado para {quant})"]
                        if moe_used
                        else []
                    )
                    + [
                        f"Elegida cuantización {quant} con KV {kv}: status={status}",
                        f"Contexto máximo automático: {max_ctx} tokens"
                        + (
                            f" (cabrían {cabe_ctx}, pero dejarían menos capas en la gráfica)"
                            if max_ctx < cabe_ctx
                            else ""
                        ),
                        f"Memoria estimada total: {round(total, 2)} GB"
                        + (
                            f" (de los cuales ~{round(total - snap.capacity_gb(1.0), 1)}GB "
                            f"se paginarán desde disco)"
                            if status == "disk" and total > snap.capacity_gb(1.0)
                            else ""
                        ),
                    ],
                    estimated_total_gb=round(total, 2),
                )
                # Preferimos status='ok' o 'moe' sobre 'partial' sobre 'cpu' sobre 'disk'
                if best is None or _STATUS_RANK.get(status, 9) < _STATUS_RANK.get(best.status, 9):
                    best = cfg
                elif status == best.status and status in {"partial", "disk"} and quant == piso:
                    # Repartido con la RAM manda cuánto queda en la gráfica: la versión más ligera
                    # sin bajar de la calidad recomendada, no la de más calidad (un 12B a Q8_0
                    # dejaría 7 de sus 40 capas en una tarjeta de 8 GB). Y si ni así cabe, la que
                    # menos se queda leyendo del disco.
                    if best.quant != quant:
                        best = cfg
                if status in {"ok", "moe"}:
                    return best

    if best:
        return best

    # No cabe ni en CPU
    return OptimalConfig(
        engine=engine_id,
        model_id=model_id,
        feasible=False,
        status="fail",
        rationale=rationale
        + ["Ninguna combinación cabe en este hardware. Considera un modelo más pequeño."],
    )


def quant_candidates(
    engine_id: str,
    model_id: str,
    hw: HardwareInfo | None = None,
    quant_floor: str | None = None,
) -> list[OptimalConfig]:
    """Configuraciones viables de un modelo, UNA por cuantización, de más a menos recomendable.

    Para quien tenga que elegir una cuantización que además EXISTA en el repo: se recorre
    la lista y se usa la primera que exista. La primera de todas coincide con lo que
    recomienda el Dashboard. Las que quedan por debajo del piso de calidad (por defecto
    `QUALITY_FLOOR` del motor) van siempre al final, como último recurso.
    """
    hw = hw or detect_hardware()
    model = get_model(model_id)
    piso = quant_floor or QUALITY_FLOOR.get(engine_id)
    todas = quants_above_floor(engine_id, None, model)
    sobre_piso = set(quants_above_floor(engine_id, piso, model))
    kv_pref = ENGINE_KV_PREFERENCE.get(engine_id, ["f16"])

    filas: list[tuple[tuple[bool, int, int, int], OptimalConfig]] = []
    for i, quant in enumerate(todas):
        cfg = get_optimal_config(engine_id, model_id, hw, quants=[quant])
        if not cfg.feasible or cfg.quant is None:
            continue
        # Mismo criterio que `get_optimal_config`: todo en GPU (ok/moe) empata, luego la
        # KV menos comprimida y luego la cuantización de más calidad (repartido con la RAM,
        # la más ligera de las que no bajan del piso).
        rango = 0 if cfg.status in {"ok", "moe"} else _STATUS_RANK.get(cfg.status, 9)
        kv = kv_pref.index(cfg.kv_cache) if cfg.kv_cache in kv_pref else len(kv_pref)
        ligera_primero = cfg.status in {"partial", "disk"} and piso and quant in sobre_piso
        filas.append(((quant not in sobre_piso, rango, kv, -i if ligera_primero else i), cfg))
    return [cfg for _, cfg in sorted(filas, key=lambda f: f[0])]


def _fit_status_kv(
    model: Model,
    hw: compat.HardwareSnapshot,
    quant: str,
    context_len: int,
    kv_factor: float,
    kv_in_ram: bool,
    engine_id: str,
) -> compat.CompatStatus:
    """Como compat.check_compat pero con un factor KV explícito (presets de compresión)
    y la opción kv_in_ram (--no-kv-offload): la KV va a RAM, no a VRAM.
    """
    model_size = compat.get_model_size_gb(model, quant)
    # KV exacta desde arquitectura si hay metadata; si no, heurística. × factor del preset.
    kv_per_tok_gb = compat.kv_per_token_mb_f16(model) * kv_factor / 1024.0
    kv_overhead = context_len * kv_per_tok_gb

    if kv_in_ram:
        vram_need = model_size + compat.OVERHEAD_GB
        ram_extra = kv_overhead
    else:
        vram_need = model_size + kv_overhead + compat.OVERHEAD_GB
        ram_extra = 0.0
    # Que quepa la parte de GPU no basta: el resto tiene que caber en RAM.
    cabe_en_total = vram_need + ram_extra <= hw.capacity_gb(0.8)

    # MoE con offload: solo shared+gating+atención+KV deben caber en VRAM
    if model.is_moe and engine_id == "llamacpp" and hw.vram_gb > 0:
        shared = compat.moe_shared_gb(model, model_size)
        if cabe_en_total and shared + (0.0 if kv_in_ram else kv_overhead) <= hw.vram_gb:
            return "moe"

    if cabe_en_total and ram_extra <= hw.ram_gb * 0.8:
        if vram_need <= hw.vram_gb:
            return "ok"
        if hw.vram_gb > 0:
            return "partial"
    if vram_need + ram_extra <= hw.ram_gb * 0.8:
        return "cpu"
    return "fail"


def most_powerful_per_compression(
    hw: HardwareInfo | None = None,
    engine_id: str = "llamacpp",
    context_len: int = 8192,
) -> list[dict[str, Any]]:
    """Para cada preset de compresión KV, el modelo descargable más potente (más params)
    que corre 100% en GPU a `context_len`, con la mejor cuantización posible.

    Muestra el beneficio real de comprimir: liberar VRAM permite cargar modelos más grandes.
    """
    hw = hw or detect_hardware()
    snap = compat.HardwareSnapshot.from_hardware(hw)
    # Piso de calidad: comparamos "el más grande que cabe a calidad usable" (≥Q4_K_M).
    # Sin piso, el más potente sería siempre un modelo enorme a IQ1_S (1.5-bit, inservible).
    quants = ["Q8_0", "Q6_K", "Q5_K_M", "Q4_K_M"]
    # Solo modelos con fuente GGUF descargable (lo que llama.cpp arranca de un click)
    models = sorted(
        (m for m in load_models() if m.hf_gguf and not m.is_image),
        key=lambda m: m.params_b,
        reverse=True,
    )

    out: list[dict[str, Any]] = []
    for pid, preset in compat.COMPRESSION_PRESETS.items():
        kv_f = compat.preset_kv_factor(pid)
        in_ram = bool(preset.get("nkvo"))
        top_ok = None  # más potente 100% en VRAM (rápido)
        top_runnable = None  # más potente ejecutable (incluye MoE offload / GPU+CPU)
        for m in models:  # de más a menos potente
            for q in quants:  # de mayor a menor calidad
                st = _fit_status_kv(m, snap, q, context_len, kv_f, in_ram, engine_id)
                if st in ("ok", "moe", "partial"):
                    if top_runnable is None:
                        top_runnable = _rec_entry(m, q, st, kv_f, context_len)
                    if st == "ok":
                        if top_ok is None:
                            top_ok = _rec_entry(m, q, "ok", kv_f, context_len)
                        break  # 100% GPU para este modelo: no probar quants menores
                # Si este quant no cabe entero (partial/moe), seguimos probando quants MENORES
                # del MISMO modelo buscando un "ok" — no saltamos a un modelo más débil sin
                # antes comprobar si una cuantización más agresiva lo mete entero en GPU.
            if top_ok and top_runnable:
                break
        out.append(
            {
                "preset": pid,
                "label": preset["label"],
                "kv_k": preset["kv_k"],
                "kv_v": preset["kv_v"],
                "kv_in_ram": in_ram,
                "kv_factor": round(kv_f, 3),
                "desc": preset["desc"],
                "top_full_gpu": top_ok,
                "top_runnable": top_runnable,
            }
        )
    return out


def _rec_entry(
    model: Model, quant: str, status: str, kv_f: float, context_len: int
) -> dict[str, Any]:
    size = compat.get_model_size_gb(model, quant)
    kv_per_tok_gb = compat.kv_per_token_mb_f16(model) * kv_f / 1024.0
    kv_gb = context_len * kv_per_tok_gb
    return {
        "id": model.id,
        "name": model.name,
        "params_b": model.params_b,
        "is_moe": model.is_moe,
        "quant": quant,
        "status": status,
        "model_size_gb": round(size, 2),
        "kv_gb": round(kv_gb, 2),
        "context_len": context_len,
    }


def _estimate_moe_offload(
    model: Model,
    hw: compat.HardwareSnapshot,
    quant: str = "Q4_K_M",
    vram_budget_gb: float | None = None,
    context_len: int | None = None,
) -> int | None:
    """El menor --n-cpu-moe con el que los pesos que quedan en GPU MÁS la KV caben.

    `vram_budget_gb` es la VRAM libre de verdad (ver `_vram_disponible`); sin él se usa la
    total. `context_len` es el contexto para el que se reserva la KV (a f16, el peor caso):
    pásalo cuando el usuario lo fija, o 0 si la KV va a RAM. Por defecto se reservan
    `MOE_CONTEXT_RESERVE` tokens.

    Devuelve None si no es MoE, si no hay GPU o si el modelo entero ya cabe. Si no cabe ni
    con todos los expertos en CPU devuelve `n_layer`, y entonces `compute_optimal_ngl`
    recorta además las capas. El tamaño se mide para el quant REAL (un Q8_0 ocupa ~2× un
    Q4_K_M y necesita descargar más capas).
    """
    vram = _vram_disponible(hw, vram_budget_gb)
    if not model.is_moe or vram <= 0 or model.params_b <= 0:
        return None
    n_layers = model.n_layer or 32
    size = compat.get_model_size_gb(model, quant)
    kv_tok = compat.kv_per_token_mb_f16(model) / 1024.0

    ctx_minimo = MIN_CONTEXT if context_len is None else context_len
    if size + min(ctx_minimo, model.max_ctx) * kv_tok + compat.OVERHEAD_GB <= vram:
        return None

    ctx_reserva = MOE_CONTEXT_RESERVE if context_len is None else context_len
    kv_gb = min(ctx_reserva, model.max_ctx) * kv_tok
    for n_cpu in range(1, n_layers):
        pesos = compat.moe_weights_vram_gb(model, size, n_cpu)
        if pesos + kv_gb + compat.OVERHEAD_GB <= vram:
            return n_cpu
    return n_layers


def _gpu_mem_fraction(vram_total_gb: float, headroom_gb: float = 1.0) -> float:
    """Fracción de VRAM a reservar dejando margen. vLLM/SGLang pre-asignan
    `fraccion * total` y fallan si la GPU no está vacía; planificar con 0.9
    asume GPU vacía. Reservamos `headroom_gb` (el runtime afina luego con la
    VRAM libre real). 0.9 de respaldo si no se detecta VRAM."""
    if vram_total_gb <= 0:
        return 0.9
    return round(max(0.30, min(0.92, (vram_total_gb - headroom_gb) / vram_total_gb)), 2)


def _default_flags(
    engine_id: str, model: Model, status: str, snap: compat.HardwareSnapshot | None = None
) -> dict[str, Any]:
    vram = snap.vram_gb if snap else 0.0
    if engine_id == "llamacpp":
        return {
            "flashAttn": True,
            "mlock": status == "ok",
            "noMmap": status == "ok",
            "cacheReuse": 256,
        }
    if engine_id == "ollama":
        return {"flashAttn": True}
    if engine_id == "vllm":
        return {"prefixCaching": True, "gpuMemUtil": _gpu_mem_fraction(vram)}
    if engine_id == "sglang":
        return {
            "chunkedPrefill": 8192,
            "torchCompile": False,
            "memFraction": _gpu_mem_fraction(vram),
        }
    if engine_id == "tgi":
        return {}
    return {}


def _vram_disponible(hw: compat.HardwareSnapshot, presupuesto: float | None) -> float:
    """VRAM con la que planificar: la total de la tarjeta, o el presupuesto REAL si se da.

    `presupuesto` es lo que de verdad hay libre ahora mismo (ver
    `hardware.native_vram_budget_gb`). Nunca se planifica por encima de la VRAM total, y
    si no hay medida (`None` o 0) se conserva el comportamiento de siempre para no cambiar
    los planes de quien no tiene NVML.
    """
    if not presupuesto or presupuesto <= 0:
        return hw.vram_gb
    return min(presupuesto, hw.vram_gb)


def _acotar_contexto_denso(
    model: Model, vram: float, quant: str, kv_per_tok_gb: float, ctx: int
) -> int:
    """`ctx` automático, con tope si el modelo es denso y sus pesos no caben en `vram`.

    Solo recorta si con ello entran más capas en la gráfica: sin ese premio, quitar contexto
    no sirve de nada. Los MoE tienen su propio reparto (`MOE_CONTEXT_RESERVE`). El contexto
    que pide la persona no pasa por aquí.
    """
    tope = DENSE_PARTIAL_CONTEXT
    if model.is_moe or ctx <= tope or compat.get_model_size_gb(model, quant) <= vram:
        return ctx
    con_tope, _ = _ngl_para_kv(model, vram, quant, tope * kv_per_tok_gb, None)
    sin_tope, _ = _ngl_para_kv(model, vram, quant, ctx * kv_per_tok_gb, None)
    return tope if con_tope > sin_tope else ctx


def _acotar_contexto_a_la_ram(
    model: Model,
    quant: str,
    kv_per_tok_gb: float,
    ctx: int,
    ngl: int,
    *,
    moe_offload: int | None,
    kv_in_ram: bool,
    ram_libre: float,
) -> int:
    """`ctx` automático con el que la parte que va a la RAM cabe en la que hay libre.

    El contexto se calcula con la RAM total. MEDIDO: un juego ocupaba la gráfica, así que
    yi-coder-9b Q4_K_M iba entero a la RAM con 131072 tokens (11 GB, con unos 11 libres) y el
    motor no llegó a cargar. No baja de `DENSE_PARTIAL_CONTEXT`: es lo que necesita el
    prompt de contexto largo.
    """
    n_layer = model.n_layer or 32
    en_gpu = min(ngl, n_layer)
    kv_fuera = 1.0 if kv_in_ram else 1.0 - en_gpu / n_layer
    if ctx <= DENSE_PARTIAL_CONTEXT or kv_fuera <= 0 or kv_per_tok_gb <= 0:
        return ctx
    pesos = compat.get_model_size_gb(model, quant)
    if model.is_moe and moe_offload:
        en_vram = compat.moe_weights_vram_gb(model, pesos, moe_offload, en_gpu)
        pesos_fuera = pesos - (en_vram - compat.MOE_MARGEN_GB)
    else:
        pesos_fuera = pesos * (1.0 - en_gpu / n_layer)
    para_kv = max(0.0, ram_libre * 0.7 - pesos_fuera)
    cabe = int(para_kv / (kv_per_tok_gb * kv_fuera)) // 1024 * 1024
    return max(DENSE_PARTIAL_CONTEXT, min(ctx, cabe))


def compute_optimal_ngl(
    model: Model,
    hw: compat.HardwareSnapshot,
    quant: str,
    kv_cache: str,
    context_len: int,
    moe_offload: int | None = None,
    vram_budget_gb: float | None = None,
) -> tuple[int, str]:
    """Calcula cuántas capas (de las n_layer del modelo) ofrecer a GPU.

    Devuelve (ngl, mode) donde mode ∈ {"all", "partial", "moe"}.
    Para "all": modelo completo en VRAM → ngl=999.
    Para "partial": modelo no cabe; calculamos cuántas capas caben.
    Para "moe": con los expertos descargados por --n-cpu-moe todo lo demás cabe → ngl=999.
    Si ni así cabe, "partial" también para un MoE.

    `vram_budget_gb` acota el plan a la VRAM realmente libre (ver `_vram_disponible`).
    """
    kv_overhead = context_len * compat.get_kv_per_token_gb(model, kv_cache)
    vram = _vram_disponible(hw, vram_budget_gb)
    return _ngl_para_kv(model, vram, quant, kv_overhead, moe_offload)


def _factor_kv(kv_k: str, kv_v: str) -> float:
    """Factor medio de la KV: K y V pesan lo mismo pero pueden ir a tipos distintos."""
    return (compat.KV_FACTOR.get(kv_k, 1.0) + compat.KV_FACTOR.get(kv_v, 1.0)) / 2.0


def _ngl_para_kv(
    model: Model, vram: float, quant: str, kv_overhead: float, moe_offload: int | None
) -> tuple[int, str]:
    """Reparto de capas para una KV de `kv_overhead` GB y `vram` GB (ver `compute_optimal_ngl`)."""
    n_layer = model.n_layer or 32  # fallback razonable
    model_size = compat.get_model_size_gb(model, quant)
    overhead = compat.OVERHEAD_GB

    if model.is_moe and moe_offload and moe_offload > 0:
        for ngl in range(n_layer, 0, -1):
            pesos = compat.moe_weights_vram_gb(model, model_size, moe_offload, ngl)
            if pesos + kv_overhead * ngl / n_layer + overhead <= vram:
                return (999, "moe") if ngl == n_layer else (ngl, "partial")
        return 0, "partial"

    # ¿Cabe entero?
    total = model_size + kv_overhead + overhead
    if total <= vram:
        return 999, "all"

    # Partial: cuántas capas caben en VRAM disponible (tras KV + overhead)
    # KV cache se reparte por capas igual que los pesos → ambos escalan con ngl
    # Aproximación: avail_for_layers = vram - overhead, size_per_layer_with_kv = (model_size + kv_overhead) / n_layer
    avail = vram - overhead - 0.3  # 0.3 GB para CUDA context, kernels
    if avail <= 0.5:
        return 0, "partial"  # nada cabe en GPU
    size_per_layer = (model_size + kv_overhead) / n_layer
    if size_per_layer <= 0:
        return 999, "all"
    ngl = int(avail / size_per_layer)
    ngl = max(0, min(ngl, n_layer - 1))  # nunca todas (eso sería "all")
    return ngl, "partial"


def plan_llamacpp_run(
    model: Model,
    hw: compat.HardwareSnapshot,
    *,
    quant: str,
    kv_k: str = "f16",
    kv_v: str = "f16",
    kv_in_ram: bool = False,
    moe_offload: int | None = None,
    vram_budget_gb: float | None = None,
) -> tuple[int, int, str]:
    """Plan de arranque para los parámetros EXACTOS que se van a correr.

    Devuelve (context_len, ngl, ngl_mode) calculados para el `quant` real y la KV
    efectiva (K y V pueden diferir → factor medio), incluyendo `--no-kv-offload`
    (`kv_in_ram`: la KV va a RAM, así que la limita la RAM y libera VRAM). Corrige el
    bug de dimensionar el contexto/ngl para el quant que el optimizer *habría* elegido
    en vez del que el usuario ejecuta (causaba OOM y desaprovechaba la compresión).
    """
    model_size = compat.get_model_size_gb(model, quant)
    kv_per_tok_gb = compat.kv_per_token_mb_f16(model) * _factor_kv(kv_k, kv_v) / 1024.0
    overhead = compat.OVERHEAD_GB
    vram = _vram_disponible(hw, vram_budget_gb)
    # Lo que cabe entre VRAM libre y RAM (en memoria unificada, sin sumarlas).
    capacidad = hw.model_copy(update={"vram_gb": vram}).capacity_gb(0.7)

    # VRAM que ocupan los pesos en GPU. En un MoE, los expertos de las capas que
    # `moe_offload` NO manda a CPU también cuentan.
    con_offload = bool(model.is_moe and moe_offload and moe_offload > 0)
    if con_offload:
        weights_vram = compat.moe_weights_vram_gb(model, model_size, moe_offload)
    else:
        weights_vram = model_size

    if kv_in_ram:
        # --no-kv-offload: la KV vive en RAM → el contexto lo limita la RAM, no la VRAM.
        avail_for_kv = hw.ram_gb * 0.6
        if hw.unified:  # los pesos salen de esa misma memoria
            avail_for_kv = min(avail_for_kv, capacidad - model_size - overhead)
    elif weights_vram <= vram:
        avail_for_kv = vram - weights_vram - overhead
    else:
        # Los pesos no caben enteros: offload parcial; la KV comparte lo que quede.
        avail_for_kv = max(0.0, capacidad - model_size - overhead - 0.2)
        if con_offload:
            # Cada capa que se queda en GPU arrastra su KV: un contexto enorme en RAM
            # dejaría la GPU sin capas.
            avail_for_kv = min(avail_for_kv, MOE_CONTEXT_RESERVE * kv_per_tok_gb)

    if avail_for_kv <= 0.3 or kv_per_tok_gb <= 0:
        # Acotar a max_ctx: este valor va directo al -c de arranque; un modelo con
        # ventana < 2048 fallaría al arrancar.
        max_ctx = min(2048, model.max_ctx)
    else:
        max_ctx = max(2048, min((int(avail_for_kv / kv_per_tok_gb) // 1024) * 1024, model.max_ctx))
    if not kv_in_ram:  # con la KV en RAM, el contexto no quita sitio a las capas
        max_ctx = _acotar_contexto_denso(model, vram, quant, kv_per_tok_gb, max_ctx)

    # ngl para ESTE quant. Con KV en RAM, la KV no cuenta en VRAM (ctx=0 para el cálculo).
    return ngl_for_context(
        model,
        hw,
        quant=quant,
        kv_k=kv_k,
        kv_v=kv_v,
        ctx=max_ctx,
        vram_budget_gb=vram_budget_gb,
        moe_offload=moe_offload,
        kv_in_ram=kv_in_ram,
    )


def ngl_for_context(
    model: Model,
    snap: compat.HardwareSnapshot,
    *,
    quant: str,
    kv_k: str,
    kv_v: str,
    ctx: int,
    vram_budget_gb: float | None,
    moe_offload: int | None = None,
    kv_in_ram: bool = False,
) -> tuple[int, int, str]:
    """Reparto de capas para un contexto FIJADO (p. ej. por el usuario).

    Devuelve (ctx acotado a la ventana del modelo, ngl, ngl_mode). Cambiar el contexto
    conservando el `ngl` calculado para otro desborda la VRAM: la KV crece con él.
    """
    ctx = max(1, min(int(ctx), model.max_ctx))
    kv_gb = 0.0
    if not kv_in_ram:
        kv_gb = ctx * compat.kv_per_token_mb_f16(model) * _factor_kv(kv_k, kv_v) / 1024.0
    vram = _vram_disponible(snap, vram_budget_gb)
    ngl, mode = _ngl_para_kv(model, vram, quant, kv_gb, moe_offload)
    return ctx, ngl, mode


class LaunchPlan(BaseModel):
    """Lo que hay que pasarle a llama-server para que el modelo quepa ahora mismo."""

    ctx: int
    ngl: int
    ngl_mode: str
    moe_offload: int | None = None
    vram_budget_gb: float | None = None  # None = sin medida de VRAM libre


def _libre_sin_nvidia(hw: HardwareInfo) -> float | None:
    """VRAM libre de las AMD o Intel, que solo sabe decir el propio motor. None si no aplica."""
    if not hw.gpus or hw.unified_memory or hw.gpus[0].vendor == "nvidia":
        return None
    vistas = binary_manager.llamacpp_devices()
    if vistas is None:
        return hw.usable_vram_gb
    libre = 0.0
    for gpu in hw.gpus:
        # La integrada también sale en la lista, con la RAM por memoria: se busca cada tarjeta
        # por su tamaño. La que el motor no ve (falta su driver) no cuenta.
        suya = min(vistas, key=lambda v: abs(v[0] - gpu.vram_gb), default=None)
        if suya and abs(suya[0] - gpu.vram_gb) > gpu.vram_gb * 0.15:
            suya = None
        if not suya and len(hw.gpus) == 1:
            # A una integrada con memoria reservada, Vulkan le suma además la RAM compartida.
            suya = min((v for v in vistas if v[0] > gpu.vram_gb), default=None)
        if suya:
            vistas.remove(suya)
            libre += max(0.0, min(suya[1], gpu.vram_gb) - NATIVE_MARGIN_GB)
    return round(libre, 2) or 0.01


def plan_launch(
    model: Model,
    hw: HardwareInfo,
    *,
    quant: str,
    kv_k: str,
    kv_v: str,
    kv_in_ram: bool = False,
    ctx: int | None = None,
    extra_gb: float = 0.0,
) -> LaunchPlan:
    """Plan de arranque nativo, el mismo para el benchmark y para Serve.

    Se planifica contra la VRAM LIBRE, no contra la total de la tarjeta. MEDIDO en una 3070
    de 8 GB con el escritorio ocupando 2,4 GB: el plan de llama-3.1-8b Q4_K_M salía ctx
    23552 con las 33 capas en GPU (7,3 GB) sobre 5,7 GB libres → `CUDA error: out of memory`.
    Llámalo justo antes de arrancar y con el motor anterior ya parado: si no, la VRAM que
    ese motor ocupaba cuenta como gastada.

    `ctx`: contexto fijado por el usuario. Manda sobre el calculado, y las capas se
    recalculan para él. `extra_gb`: lo que ocupa además del modelo (el proyector de visión).
    """
    snap = compat.HardwareSnapshot.from_hardware(hw, reserve_display=False)
    libre: float | None = native_vram_budget_gb()
    if not libre:
        # 0 quiere decir dos cosas: «no se puede medir» o «no queda nada». En la segunda no
        # se puede planificar con la VRAM total.
        libre = 0.01 if gpu_memory_gb()[1] > 0 else _libre_sin_nvidia(hw)
    if libre and extra_gb:
        libre = max(0.01, libre - extra_gb)
    moe = _estimate_moe_offload(
        model, snap, quant, vram_budget_gb=libre, context_len=0 if kv_in_ram else ctx
    )
    comun: dict[str, Any] = dict(
        quant=quant,
        kv_k=kv_k,
        kv_v=kv_v,
        kv_in_ram=kv_in_ram,
        moe_offload=moe,
        vram_budget_gb=libre,
    )
    if ctx:
        n_ctx, ngl, modo = ngl_for_context(model, snap, ctx=ctx, **comun)
    else:
        n_ctx, ngl, modo = plan_llamacpp_run(model, snap, **comun)
        if not snap.unified:  # ahí la RAM y la VRAM son la misma: el reparto es otro
            cabe = _acotar_contexto_a_la_ram(
                model,
                quant,
                compat.kv_per_token_mb_f16(model) * _factor_kv(kv_k, kv_v) / 1024.0,
                n_ctx,
                ngl,
                moe_offload=moe,
                kv_in_ram=kv_in_ram,
                ram_libre=ram_libre_gb(),
            )
            if cabe < n_ctx:
                n_ctx, ngl, modo = ngl_for_context(model, snap, ctx=cabe, **comun)
    return LaunchPlan(ctx=n_ctx, ngl=ngl, ngl_mode=modo, moe_offload=moe, vram_budget_gb=libre)


def benefits_summary(cfg: OptimalConfig, model: Model, hw: compat.HardwareSnapshot) -> list[str]:
    """Lista de las técnicas de optimización aplicadas con su beneficio cuantificado."""
    out: list[str] = []
    base_fp16 = model.size_base_gb
    if cfg.quant:
        size_q = compat.get_model_size_gb(model, cfg.quant)
        saved = base_fp16 - size_q
        pct = saved / base_fp16 * 100 if base_fp16 else 0
        out.append(
            f"Quantization {cfg.quant}: model from {base_fp16:.1f}GB → {size_q:.1f}GB "
            f"({pct:.0f}% less)"
        )
    if cfg.kv_cache and cfg.kv_cache != "f16":
        kv_factor = compat.KV_FACTOR.get(cfg.kv_cache, 1.0)
        out.append(f"KV-cache {cfg.kv_cache}: {(1 - kv_factor) * 100:.0f}% less context memory")
    if cfg.moe_offload:
        n_layer = model.n_layer or 32
        out.append(
            f"MoE offload --n-cpu-moe={cfg.moe_offload}: {cfg.moe_offload}/{n_layer} expert layers "
            f"on CPU. Only gating + attention use the GPU, so {model.params_b}B total params run "
            f"with far less VRAM"
        )
    if cfg.flags.get("flashAttn"):
        out.append("Flash Attention (-fa on): fused attention kernels, ~30% less memory")
    ngl = cfg.flags.get("ngl")
    if ngl is not None and ngl != 999:
        n_layer = model.n_layer or 32
        out.append(
            f"Partial layer offload (-ngl {ngl}): {ngl}/{n_layer} layers on GPU, the rest on CPU. "
            f"Low tok/s, but it makes the model runnable at all"
        )
    if cfg.flags.get("mlock"):
        out.append("Memory lock: keeps the OS from swapping the model out")
    if cfg.flags.get("noMmap"):
        out.append("No memory mapping: loads straight into memory, avoiding a second mapped copy")
    if cfg.flags.get("cacheReuse"):
        out.append(f"--cache-reuse {cfg.flags['cacheReuse']}: reuses KV from similar prompts")
    if cfg.flags.get("prefixCaching"):
        out.append("Prefix caching: vLLM reuses the prompt across requests")
    if cfg.flags.get("chunkedPrefill"):
        out.append(
            f"Chunked prefill ({cfg.flags['chunkedPrefill']}): SGLang processes the prompt in chunks"
        )
    return out
