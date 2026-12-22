"""Adaptador para llama.cpp — soporta runtime nativo (subprocess) y Docker."""

from __future__ import annotations

from pathlib import Path

from core import binary_manager, native_runtime

from .base import Engine, EngineMeta, ProgressCb, StartRequest


class LlamaCppEngine(Engine):
    def __init__(self) -> None:
        super().__init__(
            EngineMeta(
                id="llamacpp",
                name="llama.cpp",
                type="local",
                default_port=8080,
                image="ghcr.io/ggml-org/llama.cpp:server-cuda",
                optimizable=True,
                # Texto en inglés: es el FALLBACK de la UI (que traduce por
                # `engines.description.<id>`) y lo que ven los consumidores de la API.
                description="llama.cpp server with GGUF support and MoE offload (--n-cpu-moe). Native mode: downloads the official binary.",
                runtimes=["native", "docker"],
                default_runtime="native",
            )
        )

    def build_command(self, req: StartRequest) -> list[str]:
        """Comando para Docker (modelo en /models)."""
        return self._common_args(
            req, model_path=self.container_model_path(req), host="0.0.0.0", exe=None
        )

    def native_args(self, req: StartRequest) -> list[str]:
        """Args para subprocess nativo (modelo en ruta del host)."""
        return self._common_args(
            req,
            model_path=self.native_model_path(req),
            host=native_runtime.engine_host(),
            exe=binary_manager.llamacpp_binary_path(),
        )

    def _common_args(
        self, req: StartRequest, *, model_path: str | None, host: str, exe: Path | None
    ) -> list[str]:
        opts = req.engine_opts or {}
        cmd: list[str] = ["--host", host, "--port", str(req.port or self.meta.default_port)]

        if model_path:
            cmd += ["-m", model_path]

        # Projector multimodal (visión): habilita entrada de imágenes en /v1/chat/completions
        mmproj = opts.get("mmproj")
        if mmproj:
            cmd += ["--mmproj", str(mmproj)]

        ctx = opts.get("contextLen") or opts.get("context_len")
        if ctx:
            cmd += ["-c", str(int(ctx))]

        ngl = opts.get("ngl", 99 if req.gpu else 0)
        cmd += ["-ngl", str(int(ngl))]

        kv = opts.get("kvCache") or opts.get("kv_cache")
        # KV cuantizada (≠ f16) REQUIERE flash attention en llama.cpp: si no, llama-server
        # falla al arrancar. Forzamos -fa on en ese caso (load-bearing, ver AGENTS.md), aunque
        # el formulario de EnginesView no marque flash-attn.
        kv_quantized = bool(kv) and str(kv).lower() not in ("f16", "fp16")
        if kv:
            cmd += ["-ctk", str(kv), "-ctv", str(kv)]

        n_cpu_moe = opts.get("moeOffload") or opts.get("n_cpu_moe")
        if isinstance(n_cpu_moe, bool):
            n_cpu_moe = None
        if n_cpu_moe:
            cmd += ["--n-cpu-moe", str(int(n_cpu_moe))]

        cmd += native_runtime.memory_flags(
            exe,
            mlock=bool(opts.get("mlock")),
            no_mmap=bool(opts.get("noMmap") or opts.get("no_mmap")),
        )
        if opts.get("flashAttn") or opts.get("flash_attn") or kv_quantized:
            cmd += ["-fa", "on"]

        threads = opts.get("threads")
        if threads:
            cmd += ["-t", str(int(threads))]

        return cmd

    def native_exe(self):
        async def _ensure(progress: ProgressCb = None) -> Path:
            return await binary_manager.install_llamacpp(progress=progress)

        return _ensure
