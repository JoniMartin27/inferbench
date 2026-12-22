"""Interfaz abstracta de motor de inferencia (Docker o nativo)."""

from __future__ import annotations

import asyncio
import os
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any, Awaitable, Callable, Literal

from loguru import logger
from pydantic import BaseModel, Field

from core import docker_mgr, hardware, native_runtime

EngineType = Literal["local", "api"]
RuntimeKind = Literal["native", "docker"]

ProgressCb = Callable[[dict], Awaitable[None]] | None


class EngineMeta(BaseModel):
    id: str
    name: str
    type: EngineType
    default_port: int | None = None
    image: str | None = None
    optimizable: bool = True
    description: str = ""
    runtimes: list[RuntimeKind] = []  # qué runtimes soporta
    default_runtime: RuntimeKind = "docker"
    quants: list[str] = []  # cuantizaciones válidas para ESTE motor (vacío = no aplica)


class StartRequest(BaseModel):
    model_path: str | None = None
    port: int | None = None
    gpu: bool = True
    runtime: RuntimeKind | None = None  # None = usar default
    engine_opts: dict[str, Any] = Field(default_factory=dict)
    extra_env: dict[str, str] = Field(default_factory=dict)


def _docker_cache(nombre: str) -> Path:
    """Directorio del host donde los contenedores guardan los modelos (persistente)."""
    base = (
        Path(os.environ["APPDATA"]) / "InferBench"
        if os.name == "nt" and os.environ.get("APPDATA")
        else Path.home() / ".inferbench"
    )
    d = base / nombre
    d.mkdir(parents=True, exist_ok=True)
    return d


class Engine(ABC):
    meta: EngineMeta
    # Dónde guarda la imagen los modelos que descarga. Si no se monta justo ahí, los vuelve a
    # bajar en cada arranque, porque `stop()` borra el contenedor.
    docker_cache_dir = "/root/.cache/huggingface"
    docker_cache_name = "docker-hf-cache"

    def __init__(self, meta: EngineMeta) -> None:
        self.meta = meta

    @property
    def is_api(self) -> bool:
        return self.meta.type == "api"

    @abstractmethod
    def build_command(self, req: StartRequest) -> list[str]:
        """Args CLI a pasar al contenedor o al binario nativo."""

    def build_environment(self, req: StartRequest) -> dict[str, str]:
        return dict(req.extra_env)

    def build_volumes(self, req: StartRequest) -> dict[str, dict[str, str]]:
        vols: dict[str, dict[str, str]] = {}
        if req.model_path:
            host_dir = os.path.dirname(os.path.abspath(req.model_path))
            vols[host_dir] = {"bind": "/models", "mode": "ro"}
        # Caché HF persistente: vLLM/SGLang/TGI descargan el modelo dentro del contenedor;
        # sin este volumen lo re-descargarían en CADA run (lento y puede agotar el timeout).
        vols[str(_docker_cache(self.docker_cache_name))] = {
            "bind": self.docker_cache_dir,
            "mode": "rw",
        }
        return vols

    def container_model_path(self, req: StartRequest) -> str | None:
        if not req.model_path:
            return None
        return f"/models/{os.path.basename(req.model_path)}"

    def native_model_path(self, req: StartRequest) -> str | None:
        return req.model_path

    def native_args(self, req: StartRequest) -> list[str]:
        """Args para el binario nativo. Por defecto usa build_command,
        pero los motores pueden sobrescribir si la sintaxis difiere de Docker."""
        return self.build_command(req)

    def native_exe(self) -> Any:
        """Resuelve el ejecutable nativo. Los motores con runtime nativo devuelven un
        callable `(progress) -> Path | Awaitable[Path]` (para reportar progreso de
        descarga/instalación); `_start_native` normaliza cualquiera de las tres formas."""
        raise NotImplementedError(f"{self.meta.id} has no native runtime")

    def resolve_runtime(self, req: StartRequest) -> RuntimeKind:
        wanted = req.runtime or self.meta.default_runtime
        if wanted not in self.meta.runtimes:
            raise ValueError(
                f"Engine {self.meta.id} does not support runtime '{wanted}' "
                f"(supported: {self.meta.runtimes})"
            )
        return wanted

    async def start(
        self, req: StartRequest, progress: ProgressCb = None, *, outsider: bool = False
    ) -> native_runtime.ProcessStatus | docker_mgr.ContainerStatus:
        if self.is_api:
            raise ValueError(f"Engine {self.meta.id} is an API; there is nothing to start")
        # `outsider`: quien llama no está midiendo y cede ante una medición en marcha.
        runtime = self.resolve_runtime(req)
        if runtime == "docker":
            # _start_docker es bloqueante (Docker SDK síncrono: images.pull de varios GB
            # puede tardar minutos). En un hilo para no congelar el event loop de FastAPI.
            return await asyncio.to_thread(self._start_docker, req, outsider)
        return await self._start_native(req, progress, outsider)

    def _start_docker(
        self, req: StartRequest, outsider: bool = False
    ) -> docker_mgr.ContainerStatus:
        if not self.meta.image:
            raise ValueError(f"Engine {self.meta.id} has no Docker image")
        port = req.port or self.meta.default_port
        if port is None:
            raise ValueError(f"Engine {self.meta.id} needs a port")
        # GUARD de seguridad: no arrancar si no queda VRAM suficiente tras reservar el
        # margen del display → evita saturar la GPU y congelar la pantalla. Surfacea error.
        if req.gpu:
            safe = hardware.safe_gpu_fraction()
            if safe < 0.15:
                free, total = hardware.gpu_memory_gb()
                raise RuntimeError(
                    f"Not enough VRAM to start {self.meta.id} without starving the display "
                    f"({free:.1f} of {total:.1f} GB free; headroom is reserved for the display). "
                    f"Close apps using the GPU, pick a smaller/more quantized model, or "
                    f"lower INFERBENCH_GPU_RESERVE_GB if this GPU does not drive your monitor."
                )
        # El contenedor escucha en `port` (build_command usa req.port or default_port);
        # publicar host:port → container:port. Clavarlo a default_port dejaba el motor
        # inalcanzable si el llamador pasaba un req.port distinto.
        # Solo en loopback (o donde diga INFERBENCH_ENGINE_HOST): Docker publica en todas las
        # interfaces por defecto y estos motores no piden contraseña.
        ports = {f"{port}/tcp": (native_runtime.engine_host(), port)}
        # Un comando vacío ([]) significa "usa el CMD por defecto de la imagen" (p.ej. el
        # contenedor de Ollama arranca su daemon solo). Pasar [] a docker-py SOBREESCRIBE el
        # CMD con nada → contenedor inútil. Lo convertimos a None para respetar el default.
        command = self.build_command(req) or None
        return docker_mgr.start(
            self.meta.id,
            image=self.meta.image,
            command=command,
            ports=ports,
            environment=self.build_environment(req),
            volumes=self.build_volumes(req),
            gpu=req.gpu,
            guard=native_runtime.check_free if outsider else None,
        )

    async def _start_native(
        self, req: StartRequest, progress: ProgressCb, outsider: bool = False
    ) -> native_runtime.ProcessStatus:
        exe = self.native_exe()
        if hasattr(exe, "__await__"):
            exe = await exe  # type: ignore
        elif callable(exe):
            exe = exe(progress)
            if hasattr(exe, "__await__"):
                exe = await exe
        port = req.port or self.meta.default_port
        return await asyncio.to_thread(
            native_runtime.start,
            self.meta.id,
            exe=exe,
            args=await asyncio.to_thread(self.native_args, req),
            env=self.build_environment(req),
            port=port,
            outsider=outsider,
        )

    def stop(self) -> native_runtime.ProcessStatus | docker_mgr.ContainerStatus:
        # Probar ambos runtimes — el que esté activo
        n = native_runtime.status(self.meta.id)
        if n.state == "running":
            return native_runtime.stop(self.meta.id)
        try:
            return docker_mgr.stop(self.meta.id)
        except docker_mgr.DockerUnavailableError:
            return native_runtime.stop(self.meta.id)

    def status(self) -> native_runtime.ProcessStatus | docker_mgr.ContainerStatus:
        # Si hay proceso nativo activo, ese gana
        n = native_runtime.status(self.meta.id)
        if n.state == "running":
            return n
        try:
            d = docker_mgr.status(self.meta.id)
            if d.state in ("running", "exited", "created", "paused", "restarting", "dead"):
                return d
            # Docker apagado: para un motor solo-Docker el nativo informará "missing";
            # propaga "docker-unavailable" para que la UI muestre el badge correcto.
            if d.state == "docker-unavailable" and n.state in ("missing", "stopped"):
                return d
        except docker_mgr.DockerUnavailableError:
            pass
        except Exception as e:
            logger.warning(f"docker status({self.meta.id}) falló: {e}")
        return n
