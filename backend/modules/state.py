"""Qué módulos están encendidos. Persistido en la tabla `module_state` del SQLite.

Vive en la base de datos y no en un JSON aparte por una razón concreta: el arnés de pruebas
ya aísla `db.DB_PATH` antes de importar nada (ver `tests/conftest.py`), así que este estado
queda aislado sin un mecanismo nuevo. Un fichero propio en `%APPDATA%` lo leería un
`TestClient` de módulo antes de que ninguna fixture pudiera redirigirlo, y la suite pasaría
o fallaría según lo que el usuario tuviera apagado en su máquina.

Sin fila = encendido: una instalación nueva, o una que se actualiza y estrena un módulo, lo
tiene todo activo. Solo se guarda lo que el usuario ha tocado.

Este módulo NO importa `modules.registry` a nivel de módulo: `registry` importa los routers
de `api/`, y `api/benchmark.py` necesita consultar aquí si exportar a lookspan.
"""

from __future__ import annotations

import threading

from sqlalchemy.exc import OperationalError
from sqlmodel import select

from db import ModuleState, get_session

_lock = threading.Lock()
_cache: dict[str, bool] | None = None


class ModuleError(Exception):
    """Cambio de estado rechazado. `status_code` es el HTTP que le corresponde."""

    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


def _stored() -> dict[str, bool]:
    global _cache
    if _cache is not None:
        return _cache
    with _lock:
        if _cache is None:
            try:
                with get_session() as s:
                    _cache = {row.id: row.enabled for row in s.exec(select(ModuleState)).all()}
            except OperationalError:
                # La tabla aún no existe: `init_db()` corre en el lifespan y una petición
                # puede llegar antes (un TestClient sin `with`). Sin tabla nadie ha apagado
                # nada. No se cachea, para leerla de verdad en cuanto exista.
                return {}
        return _cache


def reset_cache() -> None:
    """Olvida lo leído. Para tests y para quien escriba la tabla por fuera."""
    global _cache
    with _lock:
        _cache = None


def is_enabled(module_id: str) -> bool:
    """¿Está activo? Un módulo solo lo está si también lo están los que requiere."""
    from modules import registry

    module = registry.get(module_id)
    if module is None:
        return False
    if module.core:
        return True
    stored = _stored()
    if not stored.get(module_id, True):
        return False
    return all(is_enabled(dep) for dep in module.requires)


def _closure_up(module_id: str) -> list[str]:
    """`module_id` y todo lo que requiere, transitivamente."""
    from modules import registry

    out: list[str] = []
    pending = [module_id]
    while pending:
        current = pending.pop()
        if current in out:
            continue
        out.append(current)
        pending.extend(registry.get(current).requires)
    return out


def _closure_down(module_id: str) -> list[str]:
    """`module_id` y todo lo que depende de él, transitivamente."""
    from modules import registry

    out: list[str] = []
    pending = [module_id]
    while pending:
        current = pending.pop()
        if current in out:
            continue
        out.append(current)
        pending.extend(registry.dependents(current))
    return out


def set_enabled(module_id: str, enabled: bool) -> list[str]:
    """Enciende o apaga un módulo y devuelve los ids cuyo estado ha cambiado.

    Encender arrastra lo que el módulo requiere; apagar arrastra lo que depende de él. Así
    el estado guardado nunca describe una combinación imposible (MCP sin Serve).

    Apagar se rechaza entero si alguno de los afectados está ocupado: cortar las rutas de
    un módulo con un modelo cargado dejaría la VRAM tomada sin un botón para soltarla.
    """
    from modules import registry

    module = registry.get(module_id)
    if module is None:
        raise ModuleError(404, f"Unknown module: {module_id}")
    affected = _closure_up(module_id) if enabled else _closure_down(module_id)

    if not enabled:
        for mid in affected:
            m = registry.get(mid)
            if m.core:
                raise ModuleError(
                    400, f"Module '{mid}' is part of the core and cannot be disabled."
                )
        for mid in affected:
            m = registry.get(mid)
            if m.busy is None or not is_enabled(mid):
                continue
            reason = m.busy()
            if reason:
                raise ModuleError(409, f"Module '{mid}' is busy: {reason}")

    before = {mid: is_enabled(mid) for mid in affected}
    with _lock:
        with get_session() as s:
            for mid in affected:
                if registry.get(mid).core:
                    continue
                row = s.get(ModuleState, mid)
                if row is None:
                    row = ModuleState(id=mid, enabled=enabled)
                else:
                    row.enabled = enabled
                s.add(row)
            s.commit()
    reset_cache()
    return [mid for mid in affected if is_enabled(mid) != before[mid]]
