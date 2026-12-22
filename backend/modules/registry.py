"""Registro de módulos: la tabla que dice de qué piezas está hecha la app.

Cada módulo declara sus routers, los prefijos de ruta que le pertenecen, de qué otros
módulos depende y cómo saber si está ocupado. `main.py` monta los routers desde aquí y la
guarda de `main.py` responde 503 en las rutas de un módulo apagado.

**La tabla es ESTÁTICA y los imports son normales, a propósito.** Nada de
`importlib.import_module` ni de descubrir módulos recorriendo la carpeta: PyInstaller solo
sigue imports estáticos, así que un registro dinámico funciona en desarrollo y deja la app
instalada sin rutas. Añadir un módulo es añadir una entrada a `MODULES`.

Los módulos `core` son la base que usan todos los demás (hardware, catálogo, motores) y no
se pueden apagar: figuran en el panel para que se vea de qué depende el resto.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from fastapi import APIRouter

from api import benchmark as benchmark_api
from api import quality as quality_api
from api.engines import router as engines_router
from api.hardware import router as hardware_router
from api.history import router as history_router
from api.keys import router as keys_router
from api.models import router as models_router
from api.optimize import router as optimize_router
from api.serve import router as serve_router
from api.system import router as system_router
from core import serve as serve_core


def _benchmark_busy() -> str | None:
    return benchmark_api.active_work()


def _quality_busy() -> str | None:
    return quality_api.active_work()


def _serve_busy() -> str | None:
    phase = serve_core.get_manager().status_dict().get("phase")
    if phase in ("downloading", "starting", "ready"):
        return "A model is being served. Unload it first."
    return None


@dataclass(frozen=True)
class Module:
    id: str
    title: str
    description: str
    # Routers que monta este módulo. Vacío si las rutas las monta `main.py` a mano (/mcp,
    # /api/health) o si el módulo no tiene rutas propias (lookspan).
    routers: tuple[APIRouter, ...] = ()
    # Prefijos de ruta que le pertenecen. La guarda decide por aquí, no por los routers:
    # `/mcp` es una sub-app montada y no tiene router.
    prefixes: tuple[str, ...] = ()
    requires: tuple[str, ...] = ()
    core: bool = False
    # Devuelve el motivo (en inglés, se enseña al usuario) si apagarlo ahora dejaría trabajo
    # a medias, o None si se puede apagar.
    busy: Callable[[], str | None] | None = None


MODULES: tuple[Module, ...] = (
    Module(
        id="system",
        title="System",
        description="Health check, hardware detection and this control panel.",
        routers=(hardware_router, system_router),
        prefixes=("/api/health", "/api/hardware", "/api/modules", "/api/system"),
        core=True,
    ),
    Module(
        id="catalog",
        title="Model catalog",
        description="Model catalog, local GGUF discovery, compatibility and recommendations.",
        routers=(models_router, optimize_router),
        prefixes=("/api/models", "/api/optimize"),
        core=True,
    ),
    Module(
        id="engines",
        title="Engines",
        description="Install, start and stop the local inference engines.",
        routers=(engines_router,),
        prefixes=("/api/engines",),
        core=True,
    ),
    Module(
        id="benchmark",
        title="Benchmark",
        description="Run benchmark suites and quantization sweeps against an engine.",
        routers=(benchmark_api.router,),
        prefixes=("/api/benchmark",),
        busy=_benchmark_busy,
    ),
    Module(
        id="history",
        title="History",
        description="Browse, compare and export past benchmark runs.",
        routers=(history_router,),
        prefixes=("/api/history",),
    ),
    Module(
        id="quality",
        title="Quantization quality",
        description="Measure the real damage of each quantization with llama-perplexity.",
        routers=(quality_api.router,),
        prefixes=("/api/quality",),
        busy=_quality_busy,
    ),
    Module(
        id="serve",
        title="Serve",
        description="Keep one model loaded and expose it for chat or image generation.",
        routers=(serve_router,),
        prefixes=("/api/serve",),
        busy=_serve_busy,
    ),
    Module(
        id="mcp",
        title="MCP server",
        description="Expose InferBench to MCP clients such as Claude Desktop or Cursor.",
        prefixes=("/mcp",),
        requires=("serve",),
    ),
    Module(
        id="cloud_keys",
        title="Cloud API keys",
        description="Store provider keys in the OS keyring to benchmark cloud APIs.",
        routers=(keys_router,),
        prefixes=("/api/keys",),
    ),
    Module(
        id="lookspan",
        title="Lookspan export",
        description="Export each finished run as a trace. Needs LOOKSPAN_ENDPOINT to be set.",
        requires=("benchmark",),
    ),
)

_BY_ID: dict[str, Module] = {m.id: m for m in MODULES}

# Cabecera con la que el servidor MCP marca sus llamadas al backend. Las tools de MCP hacen
# de proxy por HTTP a rutas de otros módulos, y por stdio ni siquiera pasan por `/mcp`: sin
# esta marca, apagar el módulo MCP solo cerraría el transporte HTTP.
CLIENT_HEADER = "x-inferbench-client"


def get(module_id: str) -> Module | None:
    return _BY_ID.get(module_id)


def dependents(module_id: str) -> tuple[str, ...]:
    """Módulos que declaran `module_id` en su `requires` (solo directos)."""
    return tuple(m.id for m in MODULES if module_id in m.requires)


def module_for_path(path: str) -> Module | None:
    """A qué módulo pertenece una ruta, por prefijo completo (`/api/serve` no casa
    `/api/served`)."""
    for m in MODULES:
        for prefix in m.prefixes:
            if path == prefix or path.startswith(prefix + "/"):
                return m
    return None
