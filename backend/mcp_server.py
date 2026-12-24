"""Servidor MCP "inferbench" (SDK oficial `mcp` / FastMCP).

Todas las tools son FINAS: hacen proxy vía httpx al backend REST de InferBench
(INFERBENCH_BACKEND_URL, default http://127.0.0.1:7777). Así hay UNA sola
implementación y un único proceso —el backend FastAPI— gestiona el motor.

Dos transportes comparten esta misma definición de tools:
  - HTTP: main.py monta `streamable_http_app()` bajo /mcp.
  - stdio: `inferbench-backend.exe --mcp` ejecuta `run_stdio()` (Claude Desktop / Cursor).
    El stdio NO arranca su propio motor: solo hace proxy al backend, que debe estar abierto.

El SDK `mcp` se importa de forma PEREZOSA dentro de _build_server() para que importar
este módulo (y main.py) no falle si la dependencia aún no está instalada.
"""

from __future__ import annotations

import asyncio
import os
from typing import Any

import httpx

SERVER_NAME = "inferbench"
DEFAULT_TIMEOUT = httpx.Timeout(360.0, connect=10.0)


def _server_version() -> str:
    """Versión de InferBench que se anuncia en el handshake MCP.

    Sin esto el cliente ve la versión del **SDK de mcp** como si fuera la de InferBench:
    comprobado contra el exe empaquetado, `initialize` respondía
    `serverInfo: inferbench v1.27.2` — que es la versión del paquete `mcp`, no la de la
    app. Claude Desktop y Cursor pintan ese número, así que es lo que ve el usuario.
    """
    try:
        from importlib.metadata import version

        return version("inferbench-backend")
    except Exception:  # noqa: BLE001 — ejecutado sin instalar el paquete
        return "0.0.0+dev"


# Mensaje claro cuando el backend no está accesible (stdio lanzado sin la app abierta).
_BACKEND_DOWN = (
    "InferBench is not running: open the InferBench app and try again "
    "(the MCP server only proxies to the backend on :7777)."
)


# Marca con la que el backend reconoce las llamadas de este servidor. Las tools llaman a
# rutas de otros módulos (modelos, serve…) y por stdio ni pasan por `/mcp`, así que sin
# ella apagar el módulo MCP en el panel no cortaría las tools. El nombre es el mismo que
# `modules.registry.CLIENT_HEADER`; no se importa de allí porque este fichero no depende
# del resto del backend (un test ata los dos valores).
_CLIENT_HEADERS = {"x-inferbench-client": "mcp"}


def backend_url() -> str:
    # Por HTTP, este servidor vive dentro del backend: su puerto es el del backend.
    puerto = os.environ.get("INFERBENCH_PORT", "7777")
    return os.environ.get("INFERBENCH_BACKEND_URL", f"http://127.0.0.1:{puerto}").rstrip("/")


async def _get(path: str, params: dict[str, Any] | None = None) -> Any:
    url = f"{backend_url()}{path}"
    try:
        async with httpx.AsyncClient(timeout=DEFAULT_TIMEOUT, headers=_CLIENT_HEADERS) as client:
            r = await client.get(url, params=params)
            r.raise_for_status()
            return r.json()
    except httpx.ConnectError as e:
        raise RuntimeError(_BACKEND_DOWN) from e
    except httpx.HTTPStatusError as e:
        raise RuntimeError(
            f"InferBench returned HTTP {e.response.status_code}: {e.response.text[:300]}"
        ) from e
    except httpx.HTTPError as e:
        raise RuntimeError(f"Error contacting InferBench: {e}") from e


async def _post(path: str, body: dict[str, Any] | None = None) -> Any:
    url = f"{backend_url()}{path}"
    try:
        async with httpx.AsyncClient(timeout=DEFAULT_TIMEOUT, headers=_CLIENT_HEADERS) as client:
            r = await client.post(url, json=body or {})
            # 409/4xx llevan un mensaje útil del backend → propágalo legible.
            if r.status_code >= 400:
                detail = ""
                try:
                    payload = r.json()
                    detail = payload.get("detail") or payload.get("message") or ""
                except Exception:  # noqa: BLE001
                    detail = r.text[:300]
                raise RuntimeError(f"InferBench HTTP {r.status_code}: {detail}")
            return r.json()
    except httpx.ConnectError as e:
        raise RuntimeError(_BACKEND_DOWN) from e
    except httpx.HTTPError as e:
        raise RuntimeError(f"Error contacting InferBench: {e}") from e


def _transport_security():
    """Defensa anti-DNS-rebinding del transporte HTTP de MCP.

    Es la propia del SDK (igual que el middleware del backend): solo acepta Host/Origin
    loopback. Añadimos el origen `app://` de Electron para que el handshake desde la app
    empaquetada no se bloquee. La clase no cambió entre mcp 1.x y 2.x.
    """
    from mcp.server.transport_security import TransportSecuritySettings

    return TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=["127.0.0.1:*", "localhost:*", "[::1]:*", "127.0.0.1", "localhost"],
        allowed_origins=[
            "http://127.0.0.1:*",
            "http://localhost:*",
            "http://[::1]:*",
            "app://.",
            "app://*",
        ],
    )


def _build_server():
    """Construye el server MCP con todas las tools. Importa `mcp` de forma perezosa.

    Sirve para los DOS SDK, porque el 2.0 movió las cosas de sitio:

    | | mcp 1.x | mcp 2.x |
    |---|---|---|
    | clase | `mcp.server.fastmcp.FastMCP` | `mcp.server.mcpserver.MCPServer` |
    | `streamable_http_path` | constructor | `streamable_http_app()` |
    | `transport_security` | constructor | `streamable_http_app()` |

    El resto de la superficie que usamos (`.tool()`, `.list_tools()`, `.call_tool()`,
    `.run()`, `.session_manager`) es idéntica, así que las tools de abajo no cambian.
    Sin esto, una instalación limpia resolvía mcp 2.0 y el servidor reventaba al
    construirse con `ModuleNotFoundError: No module named 'mcp.server.fastmcp'`, dejando
    Serve/MCP roto — por eso estaba acotado a `<2`.
    """
    version = _server_version()
    try:  # mcp >= 2
        from mcp.server.mcpserver import MCPServer as _Server

        mcp = _Server(SERVER_NAME, version=version)
    except ModuleNotFoundError:  # mcp 1.x
        from mcp.server.fastmcp import FastMCP as _Server

        mcp = _Server(
            SERVER_NAME,
            streamable_http_path="/",
            transport_security=_transport_security(),
        )
        # FastMCP (1.x) no acepta `version` en el constructor y deja el server interno con
        # `version=None`, y entonces el SDK responde SU propia versión en el handshake.
        # Se pone a mano sobre el server de bajo nivel, que sí lo tiene.
        interno = getattr(mcp, "_mcp_server", None)
        if interno is not None:
            interno.version = version

    @mcp.tool()
    async def list_models() -> list[dict[str, Any]]:
        """Lista el catálogo de modelos de InferBench (resumen: id, name, params_b, family)."""
        models = await _get("/api/models")
        return [
            {
                "id": m.get("id"),
                "name": m.get("name"),
                "params_b": m.get("params_b"),
                "family": m.get("family"),
                "modality": m.get("modality"),
            }
            for m in models
        ]

    @mcp.tool()
    async def recommend_models(limit: int = 5) -> list[dict[str, Any]]:
        """Top modelos ejecutables en el hardware actual (ordenados por compatibilidad)."""
        rows = await _get("/api/optimize/recommendations", params={"top": limit})
        out = []
        for r in rows[:limit]:
            model = r.get("model", {})
            cfg = r.get("config", {})
            out.append(
                {
                    "id": model.get("id"),
                    "name": model.get("name"),
                    "params_b": model.get("params_b"),
                    "best_quant": cfg.get("quant"),
                    "status": cfg.get("status"),
                    "context_len": cfg.get("context_len"),
                    "engine": cfg.get("engine"),
                }
            )
        return out

    @mcp.tool()
    async def get_hardware() -> dict[str, Any]:
        """Hardware detectado (CPU/RAM/GPU/VRAM) para elegir modelo y cuantización."""
        return await _get("/api/hardware")

    @mcp.tool()
    async def serve_model(
        model_id: str, quant: str | None = None, engine: str = "llamacpp"
    ) -> dict[str, Any]:
        """Empieza a servir un modelo de forma residente y ESPERA hasta que esté listo.

        Lanza /api/serve/load y hace polling de /api/serve/status cada ~2s hasta phase
        'ready'/'error' o ~300s; si aún carga, sigue con serve_status. Devuelve el estado final (incluye endpoint
        OpenAI y el quant elegido). InferBench elige el quant óptimo si `quant` es None.
        """
        await _post(
            "/api/serve/load",
            {"model_id": model_id, "engine": engine, "quant": quant},
        )
        loop = asyncio.get_event_loop()
        deadline = loop.time() + 300.0
        last: dict[str, Any] = {}
        while loop.time() < deadline:
            last = await _get("/api/serve/status")
            if last.get("phase") in ("ready", "error", "idle"):
                return last
            await asyncio.sleep(2.0)
        return {
            **last,
            "message": "The model is still loading after 300s. Call serve_status until its "
            "phase is 'ready' or 'error'.",
        }

    @mcp.tool()
    async def serve_status() -> dict[str, Any]:
        """Estado del modelo actualmente servido (phase, endpoint, quant, context)."""
        return await _get("/api/serve/status")

    @mcp.tool()
    async def chat(prompt: str, max_tokens: int = 512, temperature: float = 0.7) -> str:
        """Envía un prompt al modelo servido y devuelve el texto generado.

        Requiere un modelo en phase 'ready' (usa serve_model primero).
        """
        data = await _post(
            "/api/serve/chat",
            {"prompt": prompt, "max_tokens": max_tokens, "temperature": temperature},
        )
        return data.get("content", "")

    @mcp.tool()
    async def generate_image(
        prompt: str,
        steps: int | None = None,
        width: int | None = None,
        height: int | None = None,
        seed: int = -1,
        negative_prompt: str = "",
        cfg_scale: float | None = None,
    ):
        """Genera una imagen con el modelo de IMAGEN servido (stable-diffusion.cpp).

        Requiere un modelo modality='image' en phase 'ready' (sírvelo antes con serve_model,
        ej. 'sd-turbo' o 'flux.1-schnell-q4'). Devuelve la imagen para que el cliente la
        MUESTRE, más una línea de texto con seed y tiempo de generación. Deja `steps`,
        `cfg_scale`, `width` y `height` sin valor para usar los propios del modelo.
        """
        from mcp.types import ImageContent, TextContent

        data = await _post(
            "/api/serve/generate",
            {
                "prompt": prompt,
                "negative_prompt": negative_prompt,
                "steps": steps,
                "width": width,
                "height": height,
                "seed": seed,
                "cfg_scale": cfg_scale,
            },
        )
        # El backend devuelve un data URL ("data:image/png;base64,<...>"); ImageContent
        # del SDK MCP quiere el base64 PELADO + mimeType aparte.
        image_b64 = data.get("image_b64", "") or ""
        if image_b64.startswith("data:"):
            header, _, payload = image_b64.partition(",")
            mime = "image/png"
            if ";" in header and ":" in header:
                mime = header.split(":", 1)[1].split(";", 1)[0] or "image/png"
            image_b64 = payload
        else:
            mime = "image/png"
        elapsed = data.get("elapsed_s")
        used_seed = data.get("seed")
        info = (
            f"Image generated with {data.get('model_id', '?')} "
            f"({data.get('width')}x{data.get('height')}, {data.get('steps')} steps, "
            f"seed {used_seed}, {elapsed}s)."
        )
        # mcp 2.0 renombró el campo `mimeType` a `mime_type`. Construirlo con el nombre
        # viejo en 2.x deja el ImageContent sin mime y el cliente no sabe qué pintar, así
        # que preguntamos al modelo cómo se llama en la versión instalada.
        campo_mime = "mime_type" if "mime_type" in ImageContent.model_fields else "mimeType"
        return [
            ImageContent(**{"type": "image", "data": image_b64, campo_mime: mime}),
            TextContent(type="text", text=info),
        ]

    @mcp.tool()
    async def stop_model() -> dict[str, Any]:
        """Para el motor servido y libera la VRAM."""
        return await _post("/api/serve/unload")

    return mcp


# FastMCP se construye una sola vez (las tools son stateless: proxy puro al backend).
_SERVER = None


def get_server():
    """Devuelve (construyendo si hace falta) el FastMCP "inferbench"."""
    global _SERVER
    if _SERVER is None:
        _SERVER = _build_server()
    return _SERVER


_HTTP_APP: Any = None  # la app del transporte que está atendiendo ahora


def _build_http_app():
    """ASGI app del transporte streamable-http, con un gestor de sesiones recién creado."""
    global _HTTP_APP
    server = get_server()
    try:
        # mcp >= 2: la ruta y la seguridad del transporte se pasan aquí, no al constructor.
        _HTTP_APP = server.streamable_http_app(
            streamable_http_path="/",
            transport_security=_transport_security(),
        )
    except TypeError:
        # mcp 1.x: ya iban en el constructor y este método no acepta kwargs.
        # Reutiliza su gestor de sesiones, que solo se puede arrancar una vez.
        server._session_manager = None
        _HTTP_APP = server.streamable_http_app()


def http_app():
    """App para montar bajo /mcp en FastAPI. Delega en la que haya arrancado el lifespan.

    OJO: Starlette NO ejecuta el lifespan de un sub-app montado, así que main.py DEBE
    encadenar `session_manager_lifespan()` en el de la app raíz. Y lo que se monta no puede
    ser la app del SDK directamente: en mcp 2.x cada `streamable_http_app()` crea OTRO gestor
    de sesiones, así que se montaba uno y se arrancaba otro, y toda petición a /mcp moría con
    "Task group is not initialized".
    """
    _build_http_app()  # si el SDK no sirve, que se sepa al montar

    async def entrada(scope, receive, send) -> None:
        await _HTTP_APP(scope, receive, send)

    return entrada


def session_manager_lifespan():
    """Context manager async que arranca/para el gestor de sesiones HTTP de MCP.

    Pensado para encadenarse en el lifespan de la app FastAPI raíz:
        async with mcp_server.session_manager_lifespan():
            yield
    """
    _build_http_app()
    return get_server().session_manager.run()


def run_stdio() -> None:
    """Arranca el server MCP por stdio (Claude Desktop / Cursor lanzan el exe con --mcp)."""
    get_server().run(transport="stdio")


if __name__ == "__main__":
    run_stdio()
