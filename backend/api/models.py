"""Endpoints /api/models."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from core import compat, hf_hub, hf_store, local_models
from core.hardware import detect_hardware
from core.models_catalog import Model, all_models, get_model
from engines import registry

router = APIRouter(prefix="/api/models", tags=["models"])


class CompatRow(BaseModel):
    model: Model
    quant: str  # con la que se ha calculado
    status: compat.CompatStatus
    model_size_gb: float
    kv_per_token_kb: float
    estimated_total_gb: float
    max_context: int


@router.get("", response_model=list[Model])
async def list_models() -> list[Model]:
    return all_models()


@router.get("/local", response_model=list[local_models.LocalModel])
async def list_local_models(refresh: bool = False) -> list[local_models.LocalModel]:
    """Escanea carpetas conocidas + extras y devuelve todos los GGUFs locales.

    `refresh=true` tira la caché de metadata GGUF y vuelve a leer todas las cabeceras. El
    rglob se hace SIEMPRE, así que un modelo nuevo o borrado se ve sin pedir refresco;
    refresh solo hace falta si un .gguf cambió por debajo manteniendo mtime y tamaño.
    """
    # discover() hace rglob sobre ~20 carpetas y lee headers GGUF (hasta 16 MB c/u),
    # todo I/O síncrono. Fuera del event loop para no congelar el backend (regla
    # load-bearing del proyecto: no bloquear el loop).
    return await asyncio.to_thread(local_models.discover, read_metadata=True, refresh=refresh)


class SearchDirs(BaseModel):
    known: list[str]
    extra: list[str]
    extra_dirs_file: str


@router.get("/local/dirs", response_model=SearchDirs)
async def list_search_dirs() -> SearchDirs:
    return SearchDirs(
        known=[str(d) for d in local_models.KNOWN_DIRS],
        extra=[str(d) for d in local_models.get_extra_dirs()],
        extra_dirs_file=str(local_models.get_extra_dirs_file()),
    )


class ExtraDirs(BaseModel):
    dirs: list[str]


class SavedDirs(BaseModel):
    saved: list[str]


@router.post("/local/dirs", response_model=SavedDirs)
async def update_search_dirs(body: ExtraDirs) -> SavedDirs:
    saved = local_models.set_extra_dirs(body.dirs)
    return SavedDirs(saved=[str(d) for d in saved])


def _http(e: hf_hub.HubError) -> HTTPException:
    return HTTPException(e.status_code, e.message)


@router.get("/hub/search", response_model=hf_hub.HubPage)
async def hub_search(
    q: str = Query("", max_length=200),
    sort: hf_hub.Sort = "trending",
    cursor: str | None = Query(None, max_length=2000),
    min_b: float | None = Query(None, ge=0, le=100_000),
    max_b: float | None = Query(None, gt=0, le=100_000),
) -> hf_hub.HubPage:
    """Modelos GGUF de todo Hugging Face, con un veredicto orientativo para este equipo."""
    try:
        return await hf_hub.search(q, sort, cursor, min_b, max_b)
    except hf_hub.HubError as e:
        raise _http(e) from e


class HubRef(BaseModel):
    repo: str = Field(max_length=300)  # «organización/modelo», o su dirección en huggingface.co


@router.post("/hub", response_model=Model)
async def hub_add(body: HubRef) -> Model:
    """Lee un repositorio y lo guarda: desde aquí se usa como cualquier modelo del catálogo."""
    try:
        return await hf_hub.resolve(body.repo)
    except hf_hub.HubError as e:
        raise _http(e) from e


@router.delete("/hub/{model_id}")
async def hub_remove(model_id: str) -> dict[str, bool]:
    """Lo quita de la lista. No borra ficheros ni pruebas."""
    if not await asyncio.to_thread(hf_store.remove, model_id):
        raise HTTPException(404, f"Unknown model: {model_id}")
    return {"removed": True}


@router.get("/{model_id}", response_model=Model)
async def get_one(model_id: str) -> Model:
    m = get_model(model_id)
    if m is None:
        raise HTTPException(404, f"Unknown model: {model_id}")
    return m


@router.get("/compat/all", response_model=list[CompatRow])
async def compat_all(
    engine: str = Query(..., description="ID de motor"),
    quant: str = Query("Q4_K_M"),
    kv_cache: str = Query("f16"),
    context_len: int = Query(4096, ge=1, le=131_072),
    moe_offload: int | None = Query(None, ge=0, le=1_000),
) -> list[CompatRow]:
    try:
        eng = registry.get_engine(engine)
    except KeyError as e:
        raise HTTPException(404, f"Unknown engine: {engine}") from e

    hw_info = detect_hardware()
    hw = compat.HardwareSnapshot.from_hardware(hw_info, engine)
    opts = compat.EngineOpts(
        quant=quant, kv_cache=kv_cache, context_len=context_len, moe_offload=moe_offload
    )

    rows: list[CompatRow] = []
    pedida = quant
    for m in all_models():
        if engine == "llamacpp" and m.hf_gguf and m.hf_gguf.files:
            # Se sabe qué versiones hay publicadas: la cuenta se hace con la más parecida.
            propia = compat.closest_quant(list(m.hf_gguf.files), pedida)
        else:
            propia = pedida
        opts.quant = propia
        size = compat.get_model_size_gb(m, opts.quant)
        kv_mb = compat.get_kv_per_token_mb(m, opts.kv_cache)
        total = size + opts.context_len * (kv_mb / 1024.0) + 0.6
        status = compat.check_compat(m, hw, opts, engine_id=eng.meta.id, is_api=eng.is_api)
        max_ctx = compat.compute_max_context(m, hw, opts, engine_id=eng.meta.id, is_api=eng.is_api)
        rows.append(
            CompatRow(
                model=m,
                quant=propia,
                status=status,
                model_size_gb=round(size, 2),
                kv_per_token_kb=round(kv_mb * 1024, 2),
                estimated_total_gb=round(total, 2),
                max_context=max_ctx,
            )
        )
    return rows
