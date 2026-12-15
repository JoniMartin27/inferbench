"""Endpoints /api/modules — el panel de control: qué módulos hay y cuáles están activos."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from modules import registry, state

router = APIRouter(prefix="/api/modules", tags=["modules"])


class ModuleInfo(BaseModel):
    id: str
    title: str
    description: str
    core: bool
    enabled: bool
    requires: list[str]
    required_by: list[str]
    prefixes: list[str]
    # Motivo por el que ahora mismo no se puede apagar, o None.
    busy: str | None = None


class ToggleRequest(BaseModel):
    enabled: bool


class ToggleResponse(BaseModel):
    # Ids cuyo estado ha cambiado, incluidos los arrastrados por dependencias.
    changed: list[str]
    modules: list[ModuleInfo]


def _info(module: registry.Module) -> ModuleInfo:
    enabled = state.is_enabled(module.id)
    return ModuleInfo(
        id=module.id,
        title=module.title,
        description=module.description,
        core=module.core,
        enabled=enabled,
        requires=list(module.requires),
        required_by=list(registry.dependents(module.id)),
        prefixes=list(module.prefixes),
        busy=module.busy() if (enabled and module.busy) else None,
    )


def _all() -> list[ModuleInfo]:
    return [_info(m) for m in registry.MODULES]


@router.get("", response_model=list[ModuleInfo])
async def list_modules() -> list[ModuleInfo]:
    return _all()


@router.put("/{module_id}", response_model=ToggleResponse)
async def set_module(module_id: str, req: ToggleRequest) -> ToggleResponse:
    try:
        changed = state.set_enabled(module_id, req.enabled)
    except state.ModuleError as e:
        raise HTTPException(e.status_code, e.message) from e
    return ToggleResponse(changed=changed, modules=_all())
