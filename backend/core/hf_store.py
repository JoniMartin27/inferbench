"""Modelos de Hugging Face que el usuario ha abierto: se guardan para usarlos como los del catálogo.

Viven en el SQLite, no en un JSON propio, por lo mismo que `modules/state.py`: el arnés de
pruebas ya aísla la base de datos antes de importar nada.
"""

from __future__ import annotations

import threading
import time

from loguru import logger
from pydantic import ValidationError
from sqlalchemy.exc import OperationalError
from sqlmodel import select

from db import HfModel, get_session

from .models_catalog import HF_PREFIX, Model

_lock = threading.Lock()
_cache: dict[str, Model] | None = None


def id_of(repo: str) -> str:
    """«organización/modelo» → id sin barras, que viaja en rutas. HF no admite «--» en nombres."""
    return HF_PREFIX + repo.replace("/", "--")


def repo_of(model_id: str) -> str:
    return model_id.removeprefix(HF_PREFIX).replace("--", "/", 1)


def _stored() -> dict[str, Model]:
    global _cache
    if _cache is not None:
        return _cache
    with _lock:
        if _cache is None:
            try:
                with get_session() as s:
                    filas = s.exec(select(HfModel).order_by(HfModel.ts.desc())).all()
            except OperationalError:
                return {}  # la tabla aún no existe: `init_db()` corre en el lifespan
            leidos: dict[str, Model] = {}
            for f in filas:
                try:
                    leidos[f.id] = Model.model_validate_json(f.data)
                except ValidationError as e:
                    logger.warning(f"Ficha guardada ilegible, se omite: {f.id}: {e}")
            _cache = leidos
        return _cache


def reset_cache() -> None:
    global _cache
    with _lock:
        _cache = None


def all_models() -> list[Model]:
    return list(_stored().values())


def get(model_id: str) -> Model | None:
    return _stored().get(model_id)


def save(model: Model) -> None:
    with get_session() as s:
        s.merge(HfModel(id=model.id, ts=int(time.time()), data=model.model_dump_json()))
        s.commit()
    reset_cache()


def remove(model_id: str) -> bool:
    """Lo quita de la lista. Los ficheros descargados y las pruebas se quedan."""
    with get_session() as s:
        fila = s.get(HfModel, model_id)
        if fila is None:
            return False
        s.delete(fila)
        s.commit()
    reset_cache()
    return True
