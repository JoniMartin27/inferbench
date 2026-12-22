"""Endpoint /api/system: cierre ordenado de la app."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter
from pydantic import BaseModel

from api import benchmark as benchmark_api
from core import docker_mgr, native_runtime, serve

router = APIRouter(prefix="/api/system", tags=["system"])


class ShutdownResponse(BaseModel):
    stopped: bool = True


async def shutdown_engines() -> None:
    """Cancela lo que se esté midiendo y para los motores que ha arrancado este proceso."""
    benchmark_api.cancel_all()
    serve.get_manager().cancel_load()
    await asyncio.gather(
        asyncio.to_thread(native_runtime.stop_all), asyncio.to_thread(docker_mgr.stop_all)
    )


@router.post("/shutdown", status_code=202)
async def shutdown() -> ShutdownResponse:
    """Deja la GPU libre antes de que Electron mate el proceso.

    Matar el backend a la fuerza se lleva por delante a llama-server, pero no a los
    contenedores: seguirían ocupando la VRAM con la app cerrada.
    """
    await shutdown_engines()
    return ShutdownResponse()
