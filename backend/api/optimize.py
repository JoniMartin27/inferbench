"""Endpoint /api/optimize."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from core import binary_manager, compat as _compat, docker_mgr, ollama_manager, perplexity as ppl
from core.hardware import detect_hardware
from core.model_manager import (
    gguf_installed,
    hf_file_exists,
    hf_repo_exists,
    ollama_model_exists,
)
from core.models_catalog import Model, get_model, load_models, recent_since
from core.optimizer import (
    ENGINE_QUANTS,
    QUALITY_FLOOR,
    OptimalConfig,
    OptimizeRequest,
    benefits_summary,
    get_optimal_config,
    most_powerful_per_compression,
)
from engines import registry
from engines.base import Engine

router = APIRouter(prefix="/api", tags=["optimize"])

_STATUS_RANK: dict[str, int] = {"ok": 0, "moe": 1, "partial": 2, "cpu": 3, "disk": 4}

_STATUS_SCORE: dict[str, float] = {
    "ok": 1.0,
    "moe": 0.9,
    "partial": 0.7,
    "cpu": 0.3,
    "disk": 0.0,
    "fail": 0.0,
    "api": 0.8,
    "nofile": 0.0,
}


class OptimizeResponse(BaseModel):
    config: OptimalConfig
    techniques: list[str]


class RecommendationRow(BaseModel):
    model: Model
    config: OptimalConfig
    techniques: list[str]
    engine_note: str | None = None
    # «IQ1_S» no le dice nada a nadie; «1,5 bits/peso» sí. Va aquí para que la UI pueda
    # enseñar cuánto se está comprimiendo de verdad sin tener que replicar la tabla.
    bits_per_weight: float | None = None
    # Daño REAL de esta cuantización, si el usuario lo ha medido (vista Calidad). Los
    # bits/peso son una heurística prestada de la literatura; esto es una medida de SU
    # modelo en SU máquina. `None` = nadie lo ha medido, y entonces no se afirma nada.
    measured_damage: dict | None = None


class QuantOption(BaseModel):
    quant: str
    status: _compat.CompatStatus
    size_gb: float


class EngineRec(BaseModel):
    engine_id: str
    engine_name: str
    type: str
    feasible: bool
    status: _compat.CompatStatus
    best_quant: str | None = None
    context_len: int = 0
    runtime_ready: bool
    model_source: str  # "gguf" | "ollama" | "hf_repo" | "api" | "none"
    model_available: bool
    score: float  # 0–1, mayor = más recomendado


def _runtime_ready(eng_id: str, eng: Engine) -> bool:
    """Comprueba si el runtime del motor está instalado y listo sin lanzar el proceso."""
    if eng.meta.type == "api":
        return True
    for rt in eng.meta.runtimes:
        if rt == "native":
            if eng_id == "llamacpp" and binary_manager.llamacpp_fully_installed():
                return True
            if eng_id == "ollama" and ollama_manager.is_installed():
                return True
        elif rt == "docker":
            if docker_mgr.availability().get("available", False):
                return True
    return False


@router.post("/optimize", response_model=OptimizeResponse)
async def optimize(req: OptimizeRequest) -> OptimizeResponse:
    try:
        registry.get_engine(req.engine)
    except KeyError as e:
        raise HTTPException(404, f"Unknown engine: {req.engine}") from e
    cfg = get_optimal_config(req.engine, req.model_id)
    model = get_model(req.model_id)
    snap = _compat.HardwareSnapshot.from_hardware(detect_hardware())
    techniques = benefits_summary(cfg, model, snap) if model else []
    return OptimizeResponse(config=cfg, techniques=techniques)


@router.get("/optimize/recommendations", response_model=list[RecommendationRow])
async def recommendations(
    top: int = Query(15, ge=1, le=500),
    quality_floor: bool = Query(True),
) -> list[RecommendationRow]:
    """Para cada modelo del catálogo, el mejor motor+cuantización+KV que cabe en este hardware.

    **Con piso de calidad (por defecto).** Sin él, esta lista era «el modelo más grande que
    quepa, cueste lo que cueste»: en una GPU de 8 GB devolvía 15 de 15 modelos a menos de
    3 bits por peso (14× IQ1_S, 1× IQ2_XS), encabezados por un 35B a 1,5 bits/peso. Tres
    razones para no hacer eso:

    1. **El propio repo ya lo había decidido.** `optimizer.most_powerful_per_compression`
       —la tabla de Benchmark— aplica desde siempre un piso `≥Q4_K_M` con el comentario
       «sin piso, el más potente sería siempre un modelo enorme a IQ1_S (1.5-bit,
       inservible)». El Dashboard contradecía a la otra vista de la misma app.
    2. **La evidencia publicada apunta a 4 bits.** Dettmers & Zettlemoyer (ICML 2023),
       35.000 experimentos: para un presupuesto fijo de bits totales, 4 bits es
       «casi universalmente óptimo» en precisión. Su barrido va de 3 a 8 bits, así que
       IQ1_S ni siquiera entra en el rango estudiado.
    3. **inferbench no lo ha medido NUNCA.** Cero runs a IQ1_S en la base de datos. La app
       existe para desmentir promesas sin medir; no puede recomendar de portada lo que no
       ha medido.

    `quality_floor=false` devuelve la lista sin piso. No se esconde nada: se deja de
    presentar como recomendación por defecto.
    """
    # Recorre el catálogo entero: en un hilo, para no parar el event loop.
    return await asyncio.to_thread(_recommendations, top, quality_floor)


def _recommendations(top: int, quality_floor: bool) -> list[RecommendationRow]:
    hw_info = detect_hardware()
    snap = _compat.HardwareSnapshot.from_hardware(hw_info)
    local_engine_ids = ("llamacpp", "ollama")

    rows: list[RecommendationRow] = []

    for model in load_models():
        # Las cuentas son de modelos de texto y los motores también: uno de imagen no los usa.
        if model.is_image:
            continue
        best_per_engine: dict[str, OptimalConfig] = {}
        for eng_id in local_engine_ids:
            floor = QUALITY_FLOOR.get(eng_id) if quality_floor else None
            cfg = get_optimal_config(eng_id, model.id, hw=hw_info, quant_floor=floor)
            if cfg.feasible:
                best_per_engine[eng_id] = cfg

        if not best_per_engine:
            continue

        # Mejor motor: menor STATUS_RANK; en empate preferir llamacpp (más técnicas disponibles)
        winner_id = min(
            best_per_engine,
            key=lambda e: (
                _STATUS_RANK.get(best_per_engine[e].status, 9),
                0 if e == "llamacpp" else 1,
            ),
        )
        winner = best_per_engine[winner_id]
        techniques = benefits_summary(winner, model, snap)

        engine_note: str | None = None
        if "llamacpp" in best_per_engine and "ollama" in best_per_engine:
            ll_rank = _STATUS_RANK.get(best_per_engine["llamacpp"].status, 9)
            ol_rank = _STATUS_RANK.get(best_per_engine["ollama"].status, 9)
            if ol_rank < ll_rank:
                engine_note = (
                    f"Ollama tiene mejor status ({best_per_engine['ollama'].status}) que llama.cpp"
                )
            elif model.ollama_tag and ol_rank == ll_rank and winner_id == "llamacpp":
                engine_note = f"También disponible en Ollama ({model.ollama_tag})"
        elif winner_id == "ollama":
            engine_note = "Ollama recomendado (llama.cpp no compatible con este modelo)"

        rows.append(
            RecommendationRow(
                model=model,
                config=winner,
                techniques=techniques,
                engine_note=engine_note,
                bits_per_weight=_compat.bits_per_weight(winner.quant) if winner.quant else None,
                measured_damage=ppl.dano_medido(
                    ppl.modelo_base_de_plantilla(
                        model.hf_gguf.file_template if model.hf_gguf else None
                    ),
                    winner.quant,
                ),
            )
        )

    # Por status (ok > moe > partial > cpu > disk) y, dentro, los del último año primero: solo
    # por tamaño, un 9B de 2024 tapaba a los 8B actuales, que contestan mejor.
    desde = recent_since()
    rows.sort(
        key=lambda r: (
            _STATUS_RANK.get(r.config.status, 9),
            (r.model.released or "") < desde,
            -r.model.params_b,
        )
    )
    return rows[:top]


@router.get("/optimize/by-compression")
async def by_compression(
    engine: str = Query("llamacpp"),
    context_len: int = Query(8192, ge=512, le=1_048_576),
) -> list[dict]:
    """Para cada preset de compresión KV, el modelo descargable más potente que cabe a
    `context_len`. Muestra cómo comprimir la KV-cache libera VRAM para modelos mayores.
    """
    return await asyncio.to_thread(
        most_powerful_per_compression, engine_id=engine, context_len=context_len
    )


@router.get("/optimize/quants", response_model=list[QuantOption])
async def quants_for_model(
    engine: str = Query(..., description="ID del motor"),
    model_id: str = Query(..., description="ID del modelo"),
    kv_cache: str = Query("f16"),
    context_len: int = Query(4096),
) -> list[QuantOption]:
    """Para un (motor, modelo), devuelve cada cuantización con su status real:
    primero comprueba compatibilidad de hardware y después verifica que el archivo
    o modelo realmente existe en HuggingFace / registro de Ollama.
    """
    model = get_model(model_id)
    if model is None:
        raise HTTPException(404, f"Unknown model: {model_id}")
    try:
        eng = registry.get_engine(engine)
    except KeyError as e:
        raise HTTPException(404, f"Unknown engine: {engine}") from e

    quants = ENGINE_QUANTS.get(engine, [])
    if eng.meta.type == "api":
        return [QuantOption(quant="none", status="api", size_gb=0.0)]

    snap = _compat.HardwareSnapshot.from_hardware(detect_hardware())

    # 1ª pasada: compatibilidad de hardware (VRAM / RAM)
    rows: list[QuantOption] = []
    for q in quants:
        opts = _compat.EngineOpts(quant=q, kv_cache=kv_cache, context_len=context_len)
        status = _compat.check_compat(model, snap, opts, engine_id=engine, is_api=False)
        size = _compat.get_model_size_gb(model, q)
        rows.append(QuantOption(quant=q, status=status, size_gb=round(size, 2)))

    # 2ª pasada: verificar que el archivo/modelo realmente existe en el origen remoto.
    # Solo se comprueban las quants que el hardware admitiría (evita HEAD innecesarios).
    # Los requests van en paralelo con asyncio.gather y se cachean 20 min.

    def _all_nofile(rows: list[QuantOption]) -> list[QuantOption]:
        """Marca como 'nofile' las filas que el hardware sí admitiría (no toca disk/fail)."""
        return [
            (
                QuantOption(quant=r.quant, status="nofile", size_gb=r.size_gb)
                if r.status not in ("disk", "fail")
                else r
            )
            for r in rows
        ]

    if engine == "llamacpp" and model.hf_gguf:
        # Llamacpp: comprobación por archivo individual (.gguf)
        async def _check_gguf(row: QuantOption) -> QuantOption:
            if row.status in ("disk", "fail", "api"):
                return row
            if gguf_installed(model, row.quant):
                return row  # ya en caché local → existe
            filename = model.hf_gguf.file_template.format(quant=row.quant)
            exists = await hf_file_exists(model.hf_gguf.repo, filename)
            if not exists:
                return QuantOption(quant=row.quant, status="nofile", size_gb=row.size_gb)
            return row

        rows = list(await asyncio.gather(*[_check_gguf(r) for r in rows]))

    elif engine == "ollama" and model.ollama_tag:
        # Ollama: una sola comprobación del tag base; si no existe, todas las quants = nofile
        base_exists = await ollama_model_exists(model.ollama_tag)
        if not base_exists:
            rows = _all_nofile(rows)

    elif engine in ("vllm", "sglang", "tgi") and model.hf_repo:
        # Docker engines: comprobación del repo HF (README.md como sonda)
        repo_exists = await hf_repo_exists(model.hf_repo)
        if not repo_exists:
            rows = _all_nofile(rows)

    return rows


@router.get("/optimize/model-engines", response_model=list[EngineRec])
async def model_engines(
    model_id: str = Query(..., description="ID del modelo"),
) -> list[EngineRec]:
    """Para un modelo concreto, devuelve todos los motores con su compatibilidad,
    mejor cuantización y un score (0–1) que indica cuán bien está optimizado ese
    motor para el modelo en el hardware actual.
    Ordenados de mayor a menor score.
    """
    model = get_model(model_id)
    if model is None:
        raise HTTPException(404, f"Unknown model: {model_id}")

    engines = registry.list_engines()

    def _sondear() -> list[tuple[OptimalConfig, bool]]:
        """Lo síncrono y lento (el sondeo de Docker son cientos de ms), todo en UN hilo:
        así los motores Docker comparten el sondeo cacheado en vez de repetirlo a la vez."""
        hw_info = detect_hardware()
        return [
            (
                get_optimal_config(eng.meta.id, model_id, hw=hw_info),
                _runtime_ready(eng.meta.id, eng),
            )
            for eng in engines
        ]

    async def _rec(eng: Engine, cfg: OptimalConfig, runtime_ready: bool) -> EngineRec:
        eng_id = eng.meta.id
        is_api = eng.meta.type == "api"

        # Fuente del modelo y disponibilidad remota
        if is_api:
            model_source = "api"
            model_available = True
        elif eng_id == "llamacpp":
            model_source = "gguf"
            if model.hf_gguf and cfg.quant:
                if gguf_installed(model, cfg.quant):
                    model_available = True
                else:
                    filename = model.hf_gguf.file_template.format(quant=cfg.quant)
                    model_available = await hf_file_exists(model.hf_gguf.repo, filename)
            else:
                model_available = bool(model.hf_gguf)  # sin hf_gguf → no auto-descargable
        elif eng_id == "ollama":
            model_source = "ollama"
            model_available = bool(model.ollama_tag) and await ollama_model_exists(
                model.ollama_tag  # type: ignore[arg-type]
            )
        elif eng_id in ("vllm", "sglang", "tgi"):
            model_source = "hf_repo"
            model_available = bool(model.hf_repo) and await hf_repo_exists(
                model.hf_repo  # type: ignore[arg-type]
            )
        else:
            model_source = "none"
            model_available = False

        # Score: calidad de compatibilidad × disponibilidad × runtime instalado
        base = _STATUS_SCORE.get(cfg.status, 0.0) if cfg.feasible else 0.0
        score = base * (1.0 if model_available else 0.0) * (1.0 if runtime_ready else 0.55)

        return EngineRec(
            engine_id=eng_id,
            engine_name=eng.meta.name,
            type=eng.meta.type,
            feasible=cfg.feasible and model_available,
            status=cfg.status,
            best_quant=cfg.quant,
            context_len=cfg.context_len,
            runtime_ready=runtime_ready,
            model_source=model_source,
            model_available=model_available,
            score=round(score, 3),
        )

    sondeos = await asyncio.to_thread(_sondear)
    recs = list(
        await asyncio.gather(
            *[_rec(eng, cfg, listo) for eng, (cfg, listo) in zip(engines, sondeos, strict=True)]
        )
    )
    recs.sort(key=lambda r: -r.score)
    return recs
