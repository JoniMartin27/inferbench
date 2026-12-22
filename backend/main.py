"""Entry point del backend FastAPI de InferBench."""

import asyncio
from contextlib import asynccontextmanager
from importlib.metadata import PackageNotFoundError, version as _pkg_version
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from loguru import logger

from api.modules import router as modules_router
from api.system import shutdown_engines
from core.docker_mgr import availability as docker_availability
from db import init_db, reconcile_orphan_runs
from modules import registry as module_registry
from modules import state as module_state


@asynccontextmanager
async def lifespan(app_: FastAPI):
    try:
        async with _servicio():
            yield
    finally:
        # Sin esto, llama-server sobrevive a la app con la VRAM ocupada.
        await shutdown_engines()


@asynccontextmanager
async def _servicio():
    init_db()
    # Runs que quedaron colgadas en `running` de una ejecución anterior: el proceso que las
    # ejecutaba ya no existe, así que aquí es donde se cierran. Si no, el Historial las
    # enseña "en curso" para siempre y no hay forma de pararlas.
    # Las que tenían TODOS sus resultados se recuperan como completadas (lo dice el propio
    # reconcile en su log): habían terminado y solo les faltó el último UPDATE.
    huerfanas = reconcile_orphan_runs()
    if huerfanas:
        logger.warning(f"{huerfanas} run(s) quedaron abiertas en un arranque anterior; cerradas.")
    # El transporte HTTP de MCP (montado bajo /mcp) necesita que su gestor de sesiones
    # corra durante la vida de la app. Starlette no ejecuta el lifespan de sub-apps
    # montadas, así que lo encadenamos aquí. Si `mcp` no está instalado, seguimos sin MCP
    # HTTP (el resto del backend funciona igual; el stdio se lanza por --mcp aparte).
    try:
        import mcp_server

        async with mcp_server.session_manager_lifespan():
            yield
        return
    except ModuleNotFoundError:
        logger.warning("Paquete 'mcp' no instalado: /mcp (HTTP) deshabilitado.")
    except Exception:  # noqa: BLE001
        logger.exception("No se pudo arrancar el transporte MCP HTTP; sigo sin él.")
    yield


try:
    __version__ = _pkg_version("inferbench-backend")
except PackageNotFoundError:  # ejecutado sin instalar el paquete (raro)
    __version__ = "0.0.0+dev"

app = FastAPI(title="InferBench Backend", version=__version__, lifespan=lifespan)

# Hosts loopback permitidos. La API local puede descargar y ejecutar binarios, así que
# la protegemos contra DNS-rebinding: un sitio malicioso que rebinde su dominio a
# 127.0.0.1 enviaría su propio dominio en la cabecera Host; solo aceptamos loopback.
_ALLOWED_HOSTS = {"localhost", "127.0.0.1", "::1", "testserver"}


def _hostname(host_header: str) -> str:
    h = host_header.lower().strip()
    if h.startswith("["):  # IPv6 con corchetes, ej. [::1]:7777
        return h[1:].split("]", 1)[0]
    return h.split(":", 1)[0]


def _disabled_module_for(request: Request) -> str | None:
    """Id del módulo apagado que impide atender esta petición, o None si puede pasar.

    Se decide EN CADA PETICIÓN, no al montar: las rutas están siempre montadas y lo único
    que cambia es si se atienden. Desmontar routers en caliente no es fiable en Starlette y
    dejaría a `/mcp` sin su gestor de sesiones.
    """
    owner = module_registry.module_for_path(request.url.path)
    if owner is not None and not module_state.is_enabled(owner.id):
        return owner.id
    # Las tools de MCP llegan como peticiones normales a rutas de OTROS módulos (y por
    # stdio ni pasan por /mcp). Se reconocen por la cabecera que pone `mcp_server.py`.
    if request.headers.get(module_registry.CLIENT_HEADER) == "mcp" and not (
        module_state.is_enabled("mcp")
    ):
        return "mcp"
    return None


# Se registra ANTES que la guarda de DNS-rebinding para quedar por dentro de ella: un Host
# no permitido se rechaza sin llegar a consultar el estado de los módulos.
@app.middleware("http")
async def _block_disabled_modules(request: Request, call_next):
    # Un OPTIONS no ejecuta nada del módulo: que pase. (El preflight de CORS ni siquiera
    # llega aquí: lo contesta CORSMiddleware, que queda por fuera.)
    if request.method != "OPTIONS":
        disabled = _disabled_module_for(request)
        if disabled is not None:
            return JSONResponse(
                status_code=503,
                content={
                    "detail": f"Module '{disabled}' is disabled. Enable it in Settings > Features.",
                    "code": "module_disabled",
                    "module": disabled,
                },
            )
    return await call_next(request)


def _foreign_origin(origin: str) -> bool:
    """¿La petición sale de una web que no es la app?

    `null` es lo que manda un iframe aislado, que cualquier web puede crear. La app instalada
    carga por file:// y no manda `Origin` (medido con su Electron).
    """
    if origin == "null":
        return True
    if not origin.startswith(("http://", "https://")):
        return False
    try:
        return (urlsplit(origin).hostname or "") not in _ALLOWED_HOSTS
    except ValueError:  # malformado
        return True


@app.middleware("http")
async def _block_dns_rebinding(request: Request, call_next):
    host = request.headers.get("host")
    if not host or _hostname(host) not in _ALLOWED_HOSTS:
        return JSONResponse(
            status_code=403,
            content={"detail": "Host not allowed. The InferBench API only accepts loopback."},
        )
    # CORS impide a una web LEER la respuesta, pero no enviar el POST: sin esto, cualquier
    # página abierta en el navegador podría parar un motor o lanzar una instalación.
    origin = request.headers.get("origin", "")
    if _foreign_origin(origin):
        return JSONResponse(status_code=403, content={"detail": "Origin not allowed."})
    return await call_next(request)


app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "app://.",
    ],  # Vite dev + Electron
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
async def health():
    # docker_availability() hace ping/version por el socket de Docker (bloqueante) — se
    # descarga a un hilo para no bloquear el event loop en cada chequeo de salud.
    docker_status = await asyncio.to_thread(docker_availability)
    return {"status": "ok", "version": __version__, "docker": docker_status}


# Los routers salen del registro de módulos, y se montan AL IMPORTAR este fichero (no en el
# lifespan): hay tests que construyen `TestClient(app)` sin `with`, y un montaje perezoso
# los dejaría en 404. Si un módulo está apagado lo decide la guarda de arriba, por petición.
for _module in module_registry.MODULES:
    for _router in _module.routers:
        app.include_router(_router)
app.include_router(modules_router)


# Servidor MCP por HTTP (streamable). Cualquier cliente MCP (Claude Desktop/Cursor) puede
# hablar con InferBench en http://localhost:7777/mcp. Las tools del server hacen proxy a
# estos mismos endpoints REST. El gestor de sesiones se arranca en el lifespan de arriba.
# Si `mcp` no está instalado, omitimos el mount (el resto del backend no se ve afectado).
try:
    import mcp_server

    app.mount("/mcp", mcp_server.http_app())
except ModuleNotFoundError:
    logger.warning("Paquete 'mcp' no instalado: no se monta /mcp.")
except Exception:  # noqa: BLE001
    logger.exception("No se pudo montar el transporte MCP HTTP.")


if __name__ == "__main__":
    import os
    import sys

    # Modo MCP stdio: `inferbench-backend.exe --mcp`. Claude Desktop / Cursor lanzan el
    # exe con esta flag y hablan MCP por stdin/stdout. El server MCP NO arranca su propio
    # motor: solo hace de proxy hacia el backend HTTP (que debe estar abierto). Por eso
    # NO levantamos uvicorn aquí — solo el bucle MCP por stdio.
    if "--mcp" in sys.argv:
        import mcp_server

        logger.info("Starting InferBench MCP server (stdio transport)")
        mcp_server.run_stdio()
        sys.exit(0)

    import uvicorn

    # Congelado por PyInstaller (sidecar de Electron): SIN reload. El reloader de uvicorn
    # re-ejecutaría el exe en bucle infinito (fork-bomb) y nunca llegaría a servir.
    frozen = getattr(sys, "frozen", False)
    port = int(os.environ.get("INFERBENCH_PORT", "7777"))
    logger.info(f"Starting InferBench backend on http://127.0.0.1:{port} (frozen={frozen})")
    if frozen:
        uvicorn.run(app, host="127.0.0.1", port=port)
    else:
        uvicorn.run("main:app", host="127.0.0.1", port=port, reload=True)
