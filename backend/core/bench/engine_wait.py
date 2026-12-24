"""Espera a que un motor recién arrancado responda, y dice por qué murió si no lo hace.

La comparten el benchmark y Serve: los dos arrancan el mismo proceso y fallan igual.
"""

from __future__ import annotations

import asyncio
import time

import httpx

from core import docker_mgr, native_runtime

# Tope para un motor nativo que contesta 503: ha arrancado y está cargando el modelo. Con el
# equipo ocupado tarda minutos, y cortarlo a los 120 s perdía la prueba.
MAX_CARGA_S = 600.0

# Fragmentos con los que llama-server explica por qué se ha muerto. Se buscan de abajo
# arriba en su log porque el error de verdad suele ir seguido de ruido de limpieza.
_PISTAS_FALLO = (
    "out of memory",
    "cuda error",
    "failed to load",
    "error loading model",
    "unable to load",
    "assert",
    "terminate called",
    "not enough memory",
    "insufficient",
)


def _causa_de_muerte(engine_id: str, lineas: int = 4) -> str:
    """Por qué murió el motor nativo, sacado de su propio log. '' si no dice nada útil.

    El log ya está en disco (`%APPDATA%\\InferBench\\logs\\<engine>.log`): la información
    estaba ahí todo el rato y nadie la miraba.
    """
    try:
        salida = native_runtime.logs(engine_id, tail=120)
    except Exception:  # noqa: BLE001 - diagnóstico best-effort, nunca debe romper el run
        return ""
    interesantes = [
        línea.strip()
        for línea in salida.splitlines()
        if línea.strip() and any(p in línea.lower() for p in _PISTAS_FALLO)
    ]
    return " | ".join(interesantes[-lineas:])


def _final_del_log(container: str) -> str:
    try:
        lineas = [x.strip() for x in docker_mgr.logs(container, tail=40).splitlines()]
    except Exception:  # noqa: BLE001 - diagnóstico best-effort, nunca debe romper el run
        lineas = []
    return " | ".join([x for x in lineas if x][-3:]) or "it left no log"


async def _pausa(segundos: float, cancelled: asyncio.Event | None) -> None:
    if cancelled is None:
        await asyncio.sleep(segundos)
        return
    try:
        await asyncio.wait_for(cancelled.wait(), segundos)
    except asyncio.TimeoutError:
        pass


async def wait_engine_ready(
    base_url: str,
    timeout: float = 90.0,
    *,
    engine_id: str | None = None,
    container: str | None = None,
    cancelled: asyncio.Event | None = None,
) -> None:
    """Espera a que el endpoint /v1/models responda 200.

    Con `engine_id`, comprueba además en cada vuelta que el proceso del motor SIGUE VIVO.
    MEDIDO el 2026-08-19: `llama-server` moría a los ~8 s con `CUDA error: out of memory`
    y esta función seguía reintentando hasta agotar los 120 s para acabar diciendo
    "All connection attempts failed" — un mensaje que no ayuda a nadie, teniendo la causa
    escrita en el log del motor. Ahora se aborta en cuanto el proceso desaparece y se
    reporta lo que dijo al morir.

    `container` hace lo mismo con un motor Docker (id del motor).

    Con `engine_id`, un 503 (el modelo se está cargando) alarga la espera a `MAX_CARGA_S`.

    Con `cancelled`, deja de esperar en cuanto se activa (lanza `CancelledError`): un
    contenedor puede tardar 10 minutos en estar listo y el botón de parar no puede esperar.
    """
    inicio = time.time()
    deadline = inicio + timeout
    last_err = None
    ausente = 0  # la lista de contenedores va cacheada: una sola falta puede ser vieja
    async with httpx.AsyncClient(timeout=httpx.Timeout(5.0)) as client:
        while time.time() < deadline:
            if cancelled is not None and cancelled.is_set():
                raise asyncio.CancelledError
            try:
                r = await client.get(f"{base_url.rstrip('/')}/v1/models")
                if r.status_code == 200 and (
                    engine_id is None or native_runtime.status(engine_id).state == "running"
                ):
                    return
                last_err = f"HTTP {r.status_code}"
                if engine_id is not None and r.status_code == 503 and timeout < MAX_CARGA_S:
                    timeout = MAX_CARGA_S
                    deadline = inicio + timeout
            except Exception as e:
                last_err = str(e)
            if engine_id is not None:
                estado = native_runtime.status(engine_id)
                if estado.state != "running":
                    causa = _causa_de_muerte(engine_id)
                    detalle = f": {causa}" if causa else f" ({last_err})"
                    raise RuntimeError(f"The {engine_id} engine died while starting up{detalle}")
            if container is not None:
                estado_c = await asyncio.to_thread(docker_mgr.status, container)
                ausente = ausente + 1 if estado_c.state == "missing" else 0
                if estado_c.state in ("exited", "dead") or ausente >= 3:
                    raise RuntimeError(
                        f"The {container} container stopped while starting up: "
                        f"{await asyncio.to_thread(_final_del_log, container)}"
                    )
            await _pausa(1.0, cancelled)
    raise RuntimeError(f"Engine not ready after {timeout}s ({last_err})")
