"""Modo Serve: sirve un modelo cuantizado de forma RESIDENTE y lo expone por la API
OpenAI del motor (llama.cpp → http://127.0.0.1:8080/v1).

Reutiliza la MISMA tubería que el benchmark: optimizer (quant/ctx/flags óptimos),
binary_manager (binario llama.cpp), model_manager (descarga GGUF) y native_runtime
(arranque del subprocess). A diferencia del benchmark, el motor queda corriendo y se
enruta la inferencia hacia él vía un proxy de chat simple (no-stream).

Slot ÚNICO: un solo modelo servido a la vez (igual que el patrón _LOADED de
native_runtime). La carga corre en background (asyncio.create_task) para no bloquear
el endpoint; el estado de fase/progreso se consulta vía status().
"""

from __future__ import annotations

import asyncio
import random
from typing import Any, Literal

import httpx
import psutil
from loguru import logger

from . import binary_manager, model_manager, native_runtime
from .bench.engine_wait import wait_engine_ready as _wait_engine_ready
from .bench.prompts import NO_THINKING
from .hardware import HardwareInfo, detect_hardware
from .models_catalog import ImageSpec, Model, get_model
from .optimizer import OptimalConfig, get_optimal_config, plan_launch, quant_candidates

# Endpoint del motor servido. Texto: llamacpp nativo (8080, API OpenAI /v1).
# Imagen: stable-diffusion.cpp nativo (7861, API A1111 /sdapi/v1 + OpenAI /v1/images).
ENGINE_PORTS: dict[str, int] = {"llamacpp": 8080, "stablediffusion": 7861}

# Motor por defecto según la modalidad del modelo (el frontend puede sobreescribir).
DEFAULT_ENGINE_BY_MODALITY: dict[str, str] = {"text": "llamacpp", "image": "stablediffusion"}

Phase = Literal["idle", "downloading", "starting", "ready", "error"]


def engine_endpoint(engine: str) -> str:
    """Base URL OpenAI del motor (sin /v1)."""
    port = ENGINE_PORTS.get(engine, 8080)
    return f"http://127.0.0.1:{port}"


class ServeError(Exception):
    """Error de servicio (p.ej. no hay modelo ready). El router lo mapea a HTTP."""

    def __init__(self, message: str, status_code: int = 409):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


class ServeManager:
    """Estado del slot único de Serve + ciclo de vida del motor residente.

    Thread-safety: un asyncio.Lock serializa load()/unload() para que dos cargas no
    peleen por el slot del motor. chat()/status() no necesitan el lock (solo leen
    estado o hacen proxy de red).
    """

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._task: asyncio.Task | None = None
        # Estado del slot servido. None cuando está idle.
        self.model_id: str | None = None
        self.engine: str | None = None
        self.quant: str | None = None
        self.context: int | None = None
        self.modality: str = "text"  # "text" (chat) | "image" (generate)
        self.phase: Phase = "idle"
        self.progress: float | None = None
        self.message: str = "No model served."
        self._hw: HardwareInfo | None = None

    # --- estado / serialización -------------------------------------------------

    @property
    def endpoint(self) -> str | None:
        if self.engine and self.phase in ("starting", "ready"):
            return f"{engine_endpoint(self.engine)}/v1"
        return None

    def _engine_running(self) -> bool:
        if not self.engine:
            return False
        try:
            if native_runtime.status(self.engine).state != "running":
                return False
        except Exception:  # noqa: BLE001
            return False
        # El proceso vivo puede ser de otro: el nuestro se cayó y un benchmark dejó el suyo.
        cargado = native_runtime.get_loaded(self.engine)
        return cargado is None or bool(
            cargado.get("served") and cargado.get("model") == self.model_id
        )

    def _image_defaults(self) -> dict[str, Any] | None:
        model = get_model(self.model_id) if self.model_id and self.modality == "image" else None
        return model.image.as_defaults() if model and model.image else None

    def status_dict(self) -> dict[str, Any]:
        """Estado actual del slot según el CONTRATO HTTP.

        Si el proceso del motor murió por su cuenta (crash) reflejamos 'error'.
        """
        phase = self.phase
        if phase == "ready" and not self._engine_running():
            phase = "error"
            self.phase = "error"
            self.message = "The engine process exited unexpectedly."
        served = phase == "ready" and self.model_id is not None
        return {
            "served": served,
            "model_id": self.model_id,
            "engine": self.engine,
            "quant": self.quant,
            "context": self.context,
            "modality": self.modality,
            "endpoint": self.endpoint if phase in ("ready", "starting") else None,
            "phase": phase,
            "progress": self.progress,
            "message": self.message,
            "image_defaults": self._image_defaults(),
        }

    # --- carga ------------------------------------------------------------------

    @staticmethod
    def _check_gpu_free() -> None:
        """Rechaza la carga si hay un benchmark midiendo: lo pararía o lo falsearía."""
        if ocupado := native_runtime.engine_in_use():
            raise ServeError(f"{ocupado} Stop it or wait for it to finish.", status_code=409)

    async def _pick_config(self, engine: str, model: Model, quant: str | None) -> OptimalConfig:
        """Config con la que servir. Sin `quant`, la mejor que además EXISTA en el repo."""
        if quant:
            return get_optimal_config(engine, model.id, self._hw, quants=[quant])
        candidatas = quant_candidates(engine, model.id, self._hw)
        # Las que paginan desde disco, al final: un modelo residente así es inservible.
        candidatas.sort(key=lambda c: c.status == "disk")
        for c in candidatas:
            fichero = model.hf_gguf.file_template.format(quant=c.quant)
            if model_manager.gguf_installed(model, c.quant) or await model_manager.hf_file_exists(
                model.hf_gguf.repo, fichero
            ):
                return c
        raise ServeError(
            (
                f"No configuration of {model.id} fits on this hardware."
                if not candidatas
                else f"None of the quantizations of {model.id} that fit here is published in its repo."
            ),
            status_code=400,
        )

    async def _stop_own_engine(self, engine: str | None) -> None:
        """Para el motor solo si es el que sirve este slot, no el de un benchmark."""
        cargado = native_runtime.get_loaded(engine) if engine else None
        if not engine or (cargado is not None and not cargado.get("served")):
            return
        # Sin registrar aún puede ser el de un benchmark a medio arrancar: ese no se para.
        try:
            await asyncio.to_thread(native_runtime.stop, engine, outsider=cargado is None)
        except native_runtime.EngineBusyError:
            return

    async def _clear_gpu(self) -> None:
        """Para el motor nativo que haya, sea de Serve o lo dejara puesto un benchmark.

        Va antes de planificar: si no, la VRAM que ocupa cuenta como gastada y el modelo
        acaba en CPU sin avisar. No toca el de una medición en marcha (lanza un 409).
        """
        for engine in ENGINE_PORTS:
            try:
                await asyncio.to_thread(native_runtime.stop, engine, outsider=True)
            except native_runtime.EngineBusyError as e:
                raise ServeError(str(e), status_code=409) from e

    def cancel_load(self) -> None:
        """Corta la carga en marcha, si la hay (al cerrar la app)."""
        if self._task and not self._task.done():
            self._task.cancel()

    async def _cancel_pending_task(self) -> None:
        """Cancela y espera la tarea de carga en background previa, si sigue viva.

        Sin esto, una segunda llamada a load()/_load_image() mientras la primera
        sigue descargando/arrancando sustituye la referencia a `self._task` y la
        deja huérfana: sigue corriendo sin lock, puede arrancar su motor DESPUÉS
        del nuevo (pisándolo en el mismo slot/puerto) y unload() ya no puede
        cancelarla. Debe llamarse con `self._lock` ya adquirido.
        """
        task = self._task
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            # CancelledError hereda de BaseException (no de Exception) desde 3.8: hay que
            # capturarla explícitamente o la propia cancelación que acabamos de pedir se
            # propaga sin querer. Esperado: la cancelación misma o un fallo previo de la tarea.
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass

    async def load(
        self,
        model_id: str,
        engine: str = "llamacpp",
        quant: str | None = None,
        context: int | None = None,
    ) -> dict[str, Any]:
        """Empieza a servir un modelo de forma residente SIN bloquear.

        Valida el request, resuelve quant/ctx óptimos si vienen en None, deja el slot
        en fase 'downloading' y lanza la carga real en background. Devuelve el estado
        inicial inmediatamente. Si ya está servido el MISMO model+quant+engine ready,
        reusa el motor y responde 'ready' sin reiniciar.

        Discrimina por modalidad: los modelos modality="image" se sirven con
        stable-diffusion.cpp (slot único, mismo binario=un slot de GPU), no con llama-server.
        """
        # Rechazo temprano de motores no soportados en Serve (antes del lookup del modelo),
        # para que un engine inválido dé 400 aunque el modelo no exista.
        if engine not in ENGINE_PORTS:
            raise ServeError(
                f"Engine '{engine}' is not supported in Serve (supported: "
                f"{', '.join(ENGINE_PORTS)}).",
                status_code=400,
            )
        model = get_model(model_id)
        if model is None:
            raise ServeError(f"Unknown model: {model_id}", status_code=404)
        if not model.hf_gguf:
            raise ServeError(
                f"Model {model_id} has no HuggingFace source, so it can't be "
                f"downloaded automatically.",
                status_code=400,
            )

        # Auto-selección de motor por modalidad: si el caller deja el default 'llamacpp'
        # pero el modelo es de imagen, conmutamos a stablediffusion (y viceversa no aplica).
        if model.is_image and engine == "llamacpp":
            engine = DEFAULT_ENGINE_BY_MODALITY["image"]
        # El motor de imagen solo sirve modelos de imagen y al revés.
        if model.is_image and engine != "stablediffusion":
            raise ServeError(
                f"Model {model_id} generates images; serve it with "
                f"'stablediffusion', no '{engine}'.",
                status_code=400,
            )
        if not model.is_image and engine == "stablediffusion":
            raise ServeError(
                f"Engine 'stablediffusion' only serves image models; {model_id} is a text model.",
                status_code=400,
            )

        self._check_gpu_free()
        if model.is_image:
            return await self._load_image(model_id, engine)

        async with self._lock:
            # Resolver quant/ctx óptimos cuando vienen en None (misma lógica que el bench).
            self._hw = detect_hardware()
            optimal = await self._pick_config(engine, model, quant)
            chosen_quant = quant or optimal.quant or "Q4_K_M"

            # ¿Ya servimos exactamente esto y está vivo? → reusar sin reiniciar. Si el
            # caller pide un `context` explícito distinto del ya servido, NO reusamos:
            # honramos el nuevo valor reiniciando el motor (si no, un segundo load() con
            # otro `context` se ignoraría en silencio y serviría con el ctx viejo).
            if (
                self.phase == "ready"
                and self.model_id == model_id
                and self.engine == engine
                and self.quant == chosen_quant
                and (context is None or context == self.context)
                and self._engine_running()
            ):
                logger.info(f"serve: reusando motor ya cargado {model_id}/{chosen_quant}")
                return self.status_dict()

            # Si había otra carga en curso (downloading/starting), cancelarla antes de
            # sustituir self._task — si no, queda huérfana corriendo en background.
            await self._cancel_pending_task()

            # Si había otro modelo servido, lo paramos antes de cargar el nuevo (slot único).
            await self._clear_gpu()

            # Plan provisional, con el motor anterior ya parado (si no, su VRAM contaría como
            # gastada). Se rehace justo antes de arrancar: la descarga puede tardar minutos.
            kv = optimal.kv_cache or "f16"
            plan = await asyncio.to_thread(
                plan_launch, model, self._hw, quant=chosen_quant, kv_k=kv, kv_v=kv, ctx=context
            )
            chosen_ctx = plan.ctx

            # Fijar el slot en 'downloading' y lanzar la carga real en background.
            self.model_id = model_id
            self.engine = engine
            self.quant = chosen_quant
            self.context = chosen_ctx
            self.modality = "text"
            self.phase = "downloading"
            self.progress = None
            self.message = "Preparing engine and model…"

            self._task = asyncio.create_task(
                self._run_load(model_id, engine, chosen_quant, context, kv)
            )
            return self.status_dict()

    async def _run_load(
        self,
        model_id: str,
        engine: str,
        quant: str,
        context: int | None,
        kv: str,
    ) -> None:
        """Tarea en background: binario → GGUF → arranque del motor → espera ready."""
        started = False  # si falla antes de arrancar, el motor que haya no es de esta carga
        try:
            model = get_model(model_id)
            assert model is not None  # ya validado en load()

            # 1. Binario nativo (+ DLLs CUDA). Idempotente: solo baja lo que falte.
            self.phase = "downloading"
            self.message = "Preparing the llama.cpp binary…"

            async def bin_progress(evt: dict) -> None:
                self.progress = evt.get("pct")
                self.message = f"Binary: {evt.get('phase', 'downloading')}"

            build = model.min_llamacpp
            if not await asyncio.to_thread(binary_manager.llamacpp_ready, build):
                if binary_manager.llamacpp_fully_installed():
                    # Windows no deja sustituir un ejecutable en marcha.
                    await self._clear_gpu()
                await binary_manager.install_llamacpp(progress=bin_progress, min_build=build)
            binary = binary_manager.llamacpp_binary_path()

            # 2. GGUF del modelo (auto-descarga desde HF). Idempotente vía caché.
            self.message = f"Downloading GGUF {quant}…"

            async def model_progress(evt: dict) -> None:
                pct = evt.get("pct")
                if pct is not None:
                    self.progress = pct
                self.message = f"Downloading model {quant} ({pct or 0:.0f}%)"

            if not model_manager.gguf_installed(model, quant):
                await model_manager.ensure_gguf(model, quant, progress=model_progress)
            gguf_path = model_manager.gguf_path(model, quant)

            # Visión: projector mmproj (falla suave → corre como texto).
            mmproj_path = None
            try:
                if model.hf_gguf and model.hf_gguf.mmproj:
                    if model_manager.mmproj_installed(model):
                        mmproj_path = model_manager.mmproj_path(model)
                    else:
                        mmproj_path = await model_manager.ensure_mmproj(model)
            except Exception as e:  # noqa: BLE001
                logger.warning(f"serve: mmproj falló ({e}); el modelo correrá como texto")
                mmproj_path = None

            # 3. Arranque del motor residente (mismo patrón que el bootstrap del bench).
            self.phase = "starting"
            self.progress = None
            self.message = "Starting the engine…"

            assert self._hw is not None  # lo fija load()
            # La descarga ha podido tardar minutos: puede haber empezado un benchmark, o
            # haber terminado uno dejando su motor puesto.
            await self._clear_gpu()
            plan = await asyncio.to_thread(
                plan_launch,
                model,
                self._hw,
                quant=quant,
                kv_k=kv,
                kv_v=kv,
                ctx=context,
                extra_gb=mmproj_path.stat().st_size / 1024**3 if mmproj_path else 0.0,
            )
            ctx, ngl, ngl_mode, moe = plan.ctx, plan.ngl, plan.ngl_mode, plan.moe_offload
            self.context = ctx

            n_threads = max(2, psutil.cpu_count(logical=False) or 4)
            port = ENGINE_PORTS[engine]
            args = [
                "--host",
                native_runtime.engine_host(),
                "--port",
                str(port),
                "-m",
                str(gguf_path),
                "--alias",
                model.id,
                "-c",
                str(ctx),
                "-ngl",
                str(ngl),
                "-ctk",
                kv,
                "-ctv",
                kv,
                "-t",
                str(n_threads),
                # Serve siempre activa flash attention (default del optimizer para llamacpp,
                # y obligatorio si la KV va cuantizada, kv != "f16"); a diferencia del bench,
                # aquí no hay overrides de engine_opts por request que puedan desactivarlo.
                "-fa",
                "on",
            ]
            if mmproj_path:
                args += ["--mmproj", str(mmproj_path)]
            if moe:
                args += ["--n-cpu-moe", str(moe)]

            logger.info(f"serve start [{engine}]: ctx={ctx} ngl={ngl} ({ngl_mode}) quant={quant}")
            started = True
            try:
                await asyncio.to_thread(
                    native_runtime.start, engine, exe=binary, args=args, port=port, outsider=True
                )
            except native_runtime.EngineBusyError:
                started = False  # el motor que haya es de quien está midiendo
                raise
            native_runtime.set_loaded(
                engine,
                {
                    "model": model.id,
                    "quant": quant,
                    "ctx": ctx,
                    "mmproj": bool(mmproj_path),
                    "path": str(gguf_path),
                    "resolved": {
                        "contextLen": ctx,
                        "kvCacheK": kv,
                        "kvCacheV": kv,
                        "ngl": ngl,
                        "nglMode": ngl_mode,
                        "flashAttn": True,
                        **({"moeOffload": moe} if moe else {}),
                    },
                    "served": True,
                },
            )

            self.message = "Waiting for the engine to respond…"
            await _wait_engine_ready(engine_endpoint(engine), timeout=120.0, engine_id=engine)

            self.phase = "ready"
            self.progress = 100.0
            self.message = f"Serving {model_id} ({quant}) at {self.endpoint}"
            logger.success(f"serve: {model_id}/{quant} listo en {self.endpoint}")
        except asyncio.CancelledError:
            # Una carga en curso puede cancelarse desde _cancel_pending_task() (otra
            # load() la sustituye) o desde unload(). En ambos casos, si el motor ya
            # había arrancado, hay que pararlo aquí mismo: `engine` es el parámetro de
            # ESTA tarea, no self.engine (que para entonces puede ya apuntar al nuevo).
            self.phase = "error"
            self.message = "Load cancelled."
            try:
                if started:
                    await self._stop_own_engine(engine)
            except Exception:  # noqa: BLE001
                pass
            raise
        except Exception as e:  # noqa: BLE001
            logger.exception("serve: fallo al cargar el modelo")
            self.phase = "error"
            self.progress = None
            self.message = f"Could not serve the model: {e}"
            try:
                if started:
                    await self._stop_own_engine(engine)
            except Exception:  # noqa: BLE001
                pass

    # --- carga de imagen (stable-diffusion.cpp) ---------------------------------

    async def _load_image(self, model_id: str, engine: str) -> dict[str, Any]:
        """Variante de load() para modelos de imagen. No usa el optimizer de texto:
        sd.cpp no tiene quant/ctx/ngl; el slot único sigue siendo válido (un binario en
        GPU). Lanza la carga en background y devuelve el estado inicial."""
        async with self._lock:
            model = get_model(model_id)
            assert model is not None

            # ¿Ya servimos exactamente esto y está vivo? → reusar sin reiniciar.
            if (
                self.phase == "ready"
                and self.model_id == model_id
                and self.engine == engine
                and self._engine_running()
            ):
                logger.info(f"serve: reusando server de imagen ya cargado {model_id}")
                return self.status_dict()

            # Si había otra carga en curso, cancelarla antes de sustituir self._task.
            await self._cancel_pending_task()

            # Parar el motor previo (texto o imagen): slot único de GPU.
            await self._clear_gpu()

            self.model_id = model_id
            self.engine = engine
            self.quant = None
            self.context = None
            self.modality = "image"
            self.phase = "downloading"
            self.progress = None
            self.message = "Preparing stable-diffusion.cpp and the model…"

            self._task = asyncio.create_task(self._run_load_image(model_id, engine))
            return self.status_dict()

    async def _run_load_image(self, model_id: str, engine: str) -> None:
        """Tarea en background: binario sd.cpp → checkpoint/auxiliares → arranque del server."""
        started = False
        try:
            model = get_model(model_id)
            assert model is not None and model.hf_gguf is not None

            # 1. Binario sd-server (+ DLLs CUDA). Idempotente.
            self.phase = "downloading"
            self.message = "Preparing the stable-diffusion.cpp binary…"

            async def bin_progress(evt: dict) -> None:
                self.progress = evt.get("pct")
                self.message = f"sd.cpp binary: {evt.get('phase', 'downloading')}"

            if not binary_manager.stablediffusion_fully_installed():
                await binary_manager.install_stablediffusion(progress=bin_progress)
            binary = binary_manager.stablediffusion_binary_path()

            # 2. Modelo + auxiliares desde HF (idempotente vía caché).
            async def model_progress(evt: dict) -> None:
                pct = evt.get("pct")
                if pct is not None:
                    self.progress = pct
                self.message = f"Downloading {evt.get('kind', 'model')} ({pct or 0:.0f}%)"

            opts: dict[str, Any] = {}
            gg = model.hf_gguf
            if gg.diffusion_model:
                # FLUX (multi-archivo): diffusion-model + auxiliares.
                self.message = "Downloading the diffusion model and its auxiliary files…"
                aux = await model_manager.ensure_all_aux(model, progress=model_progress)
                if "diffusion_model" not in aux:
                    raise RuntimeError(f"Could not get the diffusion model of {model_id}")
                opts["diffusion_model"] = str(aux["diffusion_model"])
                for kind in ("vae", "clip_l", "clip_g", "t5xxl", "llm"):
                    if kind in aux:
                        opts[kind] = str(aux[kind])
            else:
                # SD1.x/SDXL/SD-Turbo single-file.
                self.message = "Downloading checkpoint…"
                ckpt = await model_manager.ensure_single_file(model, progress=model_progress)
                if ckpt is None:
                    raise RuntimeError(
                        f"Model {model_id} declares neither a checkpoint (`file`) nor a diffusion model"
                    )
                opts["model"] = str(ckpt)

            # Defaults de arranque del pipeline (cfg/offload/flash-attn) desde el catálogo.
            spec = model.image
            if spec:
                opts["cfg_scale"] = spec.default_cfg_scale
                if spec.offload_to_cpu:
                    opts["offload_to_cpu"] = True
                if spec.diffusion_fa:
                    opts["diffusion_fa"] = True
                if spec.scheduler:
                    opts["scheduler"] = spec.scheduler

            # 3. Arrancar el server sd.cpp con los args del engine.
            self.phase = "starting"
            self.progress = None
            self.message = "Starting stable-diffusion.cpp…"

            from engines.base import StartRequest
            from engines.registry import get_engine

            await self._clear_gpu()
            sd_engine = get_engine(engine)
            port = ENGINE_PORTS[engine]
            req = StartRequest(port=port, gpu=True, engine_opts=opts)
            args = sd_engine.native_args(req)

            logger.info(f"serve start [image/{engine}]: {model_id} opts={list(opts)}")
            started = True
            try:
                await asyncio.to_thread(
                    native_runtime.start, engine, exe=binary, args=args, port=port, outsider=True
                )
            except native_runtime.EngineBusyError:
                started = False  # el motor que haya es de quien está midiendo
                raise
            native_runtime.set_loaded(
                engine,
                {"model": model.id, "modality": "image", "served": True},
            )

            self.message = "Waiting for the image server to respond…"
            await _wait_engine_ready(engine_endpoint(engine), timeout=180.0, engine_id=engine)

            self.phase = "ready"
            self.progress = 100.0
            self.message = f"Serving {model_id} (image) at {self.endpoint}"
            logger.success(f"serve: {model_id} (imagen) listo en {self.endpoint}")
        except asyncio.CancelledError:
            # Igual que en _run_load: si el motor ya había arrancado cuando llegó la
            # cancelación (sustitución por otra load() o unload()), pararlo aquí.
            self.phase = "error"
            self.message = "Load cancelled."
            try:
                if started:
                    await self._stop_own_engine(engine)
            except Exception:  # noqa: BLE001
                pass
            raise
        except Exception as e:  # noqa: BLE001
            logger.exception("serve: fallo al cargar el modelo de imagen")
            self.phase = "error"
            self.progress = None
            self.message = f"Could not serve the image model: {e}"
            try:
                if started:
                    await self._stop_own_engine(engine)
            except Exception:  # noqa: BLE001
                pass

    # --- generate (proxy a sd.cpp) ----------------------------------------------

    async def generate(
        self,
        prompt: str,
        negative_prompt: str = "",
        steps: int | None = None,
        width: int | None = None,
        height: int | None = None,
        seed: int = -1,
        cfg_scale: float | None = None,
        sampler: str | None = None,
    ) -> dict[str, Any]:
        """Genera una imagen vía el server sd.cpp servido. 409 si no hay modelo de imagen
        ready. Proxy a /sdapi/v1/txt2img (A1111-compat, JSON-in/JSON-out); devuelve la
        imagen como data URL PNG base64.
        """
        if self.modality != "image":
            raise ServeError(
                "No image model is being served. Load one with /api/serve/load "
                "(modality='image') and wait for phase 'ready'.",
                status_code=409,
            )
        if self.phase != "ready" or not self.endpoint:
            raise ServeError(
                "No image model is ready. Load one and wait for phase 'ready'.",
                status_code=409,
            )
        if not self._engine_running():
            self.phase = "error"
            self.message = "The image server process exited unexpectedly."
            raise ServeError("The image server is no longer running.", status_code=409)

        # Cada modelo pide lo suyo: con 20 pasos y cfg 7, los destilados (sd-turbo,
        # flux-schnell: 4 pasos y cfg 1) tardan cinco veces más y salen quemados.
        defectos = self._image_defaults() or ImageSpec().as_defaults()
        steps = steps if steps is not None else defectos["steps"]
        width = width if width is not None else defectos["width"]
        height = height if height is not None else defectos["height"]
        cfg_scale = cfg_scale if cfg_scale is not None else defectos["cfg_scale"]

        base = engine_endpoint(self.engine or "stablediffusion")
        url = f"{base}/sdapi/v1/txt2img"
        # Resolvemos -1 a una semilla CONCRETA aquí (no en sd.cpp): el endpoint A1111 de
        # sd.cpp NO devuelve la semilla efectiva (el campo `info` viene vacío y `parameters`
        # solo refleja la petición), así que si dejáramos pasar -1 nunca podríamos reportar
        # la semilla real y el resultado sería irreproducible. Elegirla nosotros es honesto
        # (no inventamos métricas: ES la semilla que de verdad usa la generación) y cumple el
        # contrato de reproducibilidad del frontend/MCP.
        effective_seed = int(seed)
        if effective_seed < 0:
            effective_seed = random.randint(0, 2**31 - 1)
        body: dict[str, Any] = {
            "prompt": prompt,
            "negative_prompt": negative_prompt or "",
            "steps": int(steps),
            "width": int(width),
            "height": int(height),
            "seed": effective_seed,
            "cfg_scale": float(cfg_scale),
            "batch_size": 1,
        }
        if sampler:
            body["sampler_name"] = sampler

        loop = asyncio.get_event_loop()
        t0 = loop.time()
        try:
            # La generación es lenta (decenas de segundos en CPU/FLUX): timeout generoso.
            async with httpx.AsyncClient(timeout=httpx.Timeout(600.0, connect=10.0)) as client:
                resp = await client.post(url, json=body)
                if resp.status_code >= 400:
                    raise ServeError(
                        f"The image server answered HTTP {resp.status_code}: {resp.text[:300]}",
                        status_code=502,
                    )
                data = resp.json()
        except ServeError:
            raise
        except Exception as e:  # noqa: BLE001
            raise ServeError(f"Could not reach the image server: {e}", status_code=502)

        elapsed = round(loop.time() - t0, 2)
        if not isinstance(data, dict):
            raise ServeError(
                "The image server returned an unexpected response.",
                status_code=502,
            )
        images = data.get("images") or []
        if not images or not isinstance(images[0], str):
            raise ServeError("The image server returned no image.", status_code=502)
        raw_b64 = images[0]
        # sd.cpp devuelve PNG base64 sin prefijo; el contrato pide data URL.
        image_b64 = raw_b64 if raw_b64.startswith("data:") else f"data:image/png;base64,{raw_b64}"
        return {
            "image_b64": image_b64,
            "model_id": self.model_id,
            "seed": effective_seed,
            "width": int(width),
            "height": int(height),
            "steps": int(steps),
            "elapsed_s": elapsed,
            "phase": self.phase,
            "message": "ok",
        }

    # --- chat (proxy) -----------------------------------------------------------

    async def chat(
        self,
        messages: list[dict[str, str]],
        max_tokens: int = 512,
        temperature: float = 0.7,
    ) -> dict[str, Any]:
        """Proxy de chat (no-stream) al endpoint OpenAI del motor servido.

        Junta el texto y lo devuelve con usage/tps. Si no hay modelo ready → ServeError
        409 (lo mapea el router).
        """
        if self.modality == "image":
            raise ServeError(
                "The served model generates images; use /api/serve/generate, not /chat.",
                status_code=409,
            )
        if self.phase != "ready" or not self.endpoint:
            raise ServeError(
                "No model is ready. Load one with /api/serve/load and wait for phase 'ready'.",
                status_code=409,
            )
        if not self._engine_running():
            self.phase = "error"
            self.message = "The engine process exited unexpectedly."
            raise ServeError("The served engine is no longer running.", status_code=409)

        url = f"{self.endpoint.rstrip('/')}/chat/completions"
        body = {
            "model": self.model_id,
            "messages": messages,
            "max_tokens": int(max_tokens),
            "temperature": float(temperature),
            "stream": False,
            # MEDIDO: Qwen3.5-0.8B gastaba 1024 tokens en razonar y la respuesta llegaba vacía.
            # Las apps conectadas al endpoint del motor siguen pudiendo pedir razonamiento.
            **NO_THINKING.get(self.engine or "", {}),
        }
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(180.0, connect=10.0)) as client:
                resp = await client.post(url, json=body)
                if resp.status_code >= 400:
                    raise ServeError(
                        f"The engine answered HTTP {resp.status_code}: {resp.text[:300]}",
                        status_code=502,
                    )
                data = resp.json()
        except ServeError:
            raise
        except Exception as e:  # noqa: BLE001
            raise ServeError(f"Could not reach the served engine: {e}", status_code=502)

        if not isinstance(data, dict):
            raise ServeError(
                "The served engine returned an unexpected response.",
                status_code=502,
            )
        choices = data.get("choices") or [{}]
        choice = choices[0] if isinstance(choices[0], dict) else {}
        mensaje = choice.get("message") or {}
        content = mensaje.get("content") or ""
        if not content and (mensaje.get("reasoning_content") or mensaje.get("reasoning")):
            # Los hay que razonan siempre (gpt-oss): sin esto, una respuesta vacía sin motivo.
            raise ServeError(
                "The model spent all its tokens thinking, with no answer. Raise max_tokens.",
                status_code=502,
            )
        usage = data.get("usage")
        # tok/s de decode: timings internos de llama-server si los expone.
        tps: float | None = None
        timings = data.get("timings") or {}
        if isinstance(timings, dict):
            tps = timings.get("predicted_per_second")
        return {
            "content": content,
            "model_id": self.model_id,
            "phase": self.phase,
            "usage": usage,
            "tps": tps,
            "message": "ok",
        }

    # --- unload -----------------------------------------------------------------

    async def unload(self) -> dict[str, Any]:
        """Para el motor servido y resetea el slot."""
        async with self._lock:
            if self._task and not self._task.done():
                self._task.cancel()
                try:
                    await self._task
                # CancelledError hereda de BaseException, no de Exception (desde 3.8):
                # capturarla explícitamente, si no la cancelación que acabamos de pedir
                # se propaga y rompe unload(). Esperado: la cancelación u otro fallo previo.
                except (asyncio.CancelledError, Exception):  # noqa: BLE001
                    pass
            engine = self.engine
            if engine:
                try:
                    await self._stop_own_engine(engine)
                except Exception as e:  # noqa: BLE001
                    logger.warning(f"serve: error parando el motor: {e}")
            self.model_id = None
            self.engine = None
            self.quant = None
            self.context = None
            self.modality = "text"
            self.phase = "idle"
            self.progress = None
            self.message = "Engine stopped. No model served."
            return {"served": False, "phase": "idle", "message": self.message}


# Instancia única del slot de Serve (mismo patrón de estado-módulo que native_runtime).
_MANAGER = ServeManager()


def get_manager() -> ServeManager:
    return _MANAGER
