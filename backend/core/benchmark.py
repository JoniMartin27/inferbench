"""Ejecución automática de benchmarks: bootstrap (binario+modelo+motor) → benchmark → teardown.

El modelo se obtiene de:
- `local_path` del request si está presente (GGUF local descubierto)
- caché local (si ya se descargó antes)
- HuggingFace (si el modelo del catálogo tiene `hf_gguf`)


Eventos SSE emitidos:
  start, log, phase
  engine.install (con pct), model.download (con pct), engine.start, engine.ready
  phase (load|warmup|sample|ttft|generate|judging|quality), tokens, result, done
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import statistics
import sys
import time
import uuid
from contextlib import nullcontext
from pathlib import Path
from typing import Any, AsyncIterator
from urllib.parse import urlparse

import httpx
import psutil
from loguru import logger
from pydantic import BaseModel, Field, field_validator, model_validator

from . import (
    binary_manager,
    compat,
    docker_mgr,
    model_manager,
    native_runtime,
    ollama_manager,
    secrets,
)
from .hardware import (
    detect_hardware,
    gpu_memory_gb,
    gpu_used_gb,
    safe_gpu_fraction,
)
from .models_catalog import Model, get_model
from .optimizer import get_optimal_config, plan_launch

# Reexport por compatibilidad. Ojo en los tests: estos nombres se parchean en `core.bench.*`
# (un parche sobre `core.benchmark.<nombre>` no alcanza a las llamadas internas del paquete).
from core.bench.prompts import (  # noqa: F401
    Check,
    Prompt,
    PROMPTS_FILE,
    _prompt_user_text,
    _image_b64,
    _image_data_url,
    _find_local_mmproj,
    _build_chat_body,
    NO_THINKING,
    load_prompts,
    get_prompt,
)

# Rigor del benchmark: por cada prompt se descarta 1 pasada de warmup (llena cachés/JIT del
# motor) y se MIDEN N pasadas reales; las métricas reportadas son la mediana de esas N, con
# su desviación estándar. Una sola muestra era ruido (sobre todo TTFT). Ajustable por env.
MEASURE_ITERS = max(1, int(os.environ.get("INFERBENCH_BENCH_ITERS", "3")))
# Caracteres de cada respuesta que se guardan (`runSummary.js` lo repite). Tiene que caber entera
# la más larga: la respuesta final va en las últimas líneas, y `audit_scoring.py` re-puntúa esto.
OUTPUT_LIMIT = 24000
# El acierto sale de la primera pasada; las demás solo miden velocidad y con esto les sobra. Sin
# el tope, un problema con desarrollo escribía cuatro veces miles de tokens.
SPEED_PASS_TOKENS = 512
WARMUP_ENABLED = os.environ.get("INFERBENCH_BENCH_NO_WARMUP") not in ("1", "true", "True")


_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
_ALLOWED_CLOUD_HOSTS = {
    "api.openai.com",
    "api.anthropic.com",
    "openrouter.ai",
    "integrate.api.nvidia.com",
}


def _validate_base_url(url: str | None) -> None:
    """Rechaza base_url que apunte a hosts distintos de loopback o APIs cloud conocidas.

    Previene SSRF: un atacante con acceso local podría redirigir las peticiones (con el
    api_key en Authorization) a servicios de metadatos cloud (169.254.169.254) o a la
    red interna.
    """
    if url is None:
        return
    host = (urlparse(url).hostname or "").lower()
    if host in _LOOPBACK_HOSTS or host in _ALLOWED_CLOUD_HOSTS:
        return
    raise ValueError(
        f"base_url host '{host}' is not allowed. "
        "Use loopback (localhost/127.0.0.1) or a known cloud API."
    )


# 127.0.0.1 y no `localhost`: en Windows `localhost` prueba primero ::1, donde no escucha
# nadie, y cada conexión nueva sumaba unos 250 ms al TTFT medido.
DEFAULT_BASE_URLS: dict[str, str] = {
    "llamacpp": "http://127.0.0.1:8080",
    "vllm": "http://127.0.0.1:8000",
    "sglang": "http://127.0.0.1:30000",
    "tgi": "http://127.0.0.1:8088",
    "ollama": "http://127.0.0.1:11434",
    "openai": "https://api.openai.com",
    "anthropic": "https://api.anthropic.com",
    "openrouter": "https://openrouter.ai/api",
    "nvidia": "https://integrate.api.nvidia.com",
}

API_ENGINES = {"openai", "anthropic", "openrouter", "nvidia"}

# Rechazan la petición si entrada + `max_tokens` no caben en el contexto. llama.cpp y Ollama
# generan hasta llenarlo: recortarles el tope solo cortaría respuestas que sí cabían.
STRICT_CONTEXT_ENGINES = {"vllm", "sglang", "tgi"}

# En las APIs no hay un modo común de apagarlo (los Claude y GPT actuales contestan 400), y lo
# que razonan cuenta dentro del tope de tokens: se les deja sitio aparte de la respuesta.
API_THINKING_TOKENS = 2048

DEFAULT_SAMPLING = {"temperature": 0.7, "top_p": 0.95}
# Sus modelos actuales solo admiten el muestreo de fábrica: con el nuestro contestan 400.
FIXED_SAMPLING = {"openai", "anthropic"}


def _check_docker_vram_budget(model: Model, quant: str, engine_id: str) -> None:
    """Rechaza ANTES de arrancar un motor Docker que no puede caber en la VRAM segura.

    El guard de `engines/base.py::_start_docker` es un SUELO ABSOLUTO (`safe < 0.15`): dice
    "¿queda algo de VRAM?", no "¿cabe ESTE modelo?". Medido en real: con el escritorio de
    Windows ocupando 4,1 GB de una 3070, `safe_gpu_fraction()` daba 0.22 → 1,76 GB
    utilizables. Pasó el suelo, el contenedor de vLLM arrancó con un modelo que necesitaba
    ~6,4 GB, y el runner **esperó 600 s** a que estuviese listo antes de rendirse con
    "Engine not ready". Diez minutos para un fallo que se sabía desde el segundo cero.

    Los motores Docker sirven el modelo SIN cuantizar salvo que se pida un método que
    entiendan (awq/gptq/fp8…), así que el tamaño que cuenta es el de fp16. Y no basta con
    los PESOS: el contenedor necesita además el contexto de CUDA y algo de KV-cache dentro
    de la misma reserva. Dos medidas reales sobre esta 3070 con `qwen2.5-0.5b` (1,0 GB de
    pesos): con ~3,8 GB de presupuesto ARRANCA y rinde 162 tok/s; con 1,6-1,8 GB se queda
    colgado hasta el timeout. De ahí el margen fijo — empírico, no teórico, y ajustable
    con `INFERBENCH_DOCKER_VRAM_OVERHEAD_GB` para quien tenga otra GPU.
    """
    quant_real = quant if quant.lower() in {"awq", "gptq", "fp8", "bitsandbytes", "eetq"} else "F16"
    pesos = compat.get_model_size_gb(model, quant_real)
    try:
        margen = float(os.environ.get("INFERBENCH_DOCKER_VRAM_OVERHEAD_GB", "1.0"))
    except ValueError:
        margen = 1.0
    necesita = pesos + margen

    free, total = gpu_memory_gb()
    if total <= 0:
        return  # sin GPU NVIDIA detectable no aplicamos el tope; el motor fallará por su cuenta
    presupuesto = safe_gpu_fraction() * total
    if necesita <= presupuesto:
        return
    raise RuntimeError(
        f"{model.id} does not fit in the VRAM available for {engine_id}: it needs "
        f"~{necesita:.1f} GB ({pesos:.1f} GB of weights + {margen:.1f} GB of CUDA context and KV "
        f"cache) and only {presupuesto:.1f} GB are usable (of {total:.1f} GB total, {free:.1f} GB "
        f"free, reserving headroom for the display). Close apps using the GPU, pick a smaller "
        f"model, or use llama.cpp with a GGUF quant, which does fit. "
        f"If this GPU does not drive your monitor, lower INFERBENCH_GPU_RESERVE_GB."
    )


def supports_vision(engine: str, model: Model | None, local_path: str | None = None) -> bool:
    """¿Puede este (motor, modelo) procesar imágenes?

    - APIs cloud: sí (gpt-4o, claude… son multimodales; el usuario elige el modelo).
    - Locales (llama.cpp nativo, vLLM/SGLang/TGI Docker): si el modelo tiene tag `vision`
      (lleva mmproj en llama.cpp; vLLM/SGLang sirven el modelo de visión completo).
    - GGUF de disco: un fichero local NO está en el catálogo, así que nunca tiene tag
      `vision` por mucho que sea un Qwen2-VL. La señal fiable es que haya un **mmproj
      hermano** en su carpeta, que es justo lo que el bootstrap va a cargar con `--mmproj`.
      Sin esto, el motor arrancaba multimodal y el gate seguía diciendo que no: el prompt
      de imagen se omitía y el run terminaba SIN NINGÚN resultado ni error visible.
    """
    if engine in API_ENGINES or bool(model and getattr(model, "is_vision", False)):
        return True
    if local_path:
        return _find_local_mmproj(Path(local_path).parent) is not None
    return False


# Lo que nunca se guarda en el historial: la clave del motor y la del juez.
SECRETOS = {"api_key": True, "judge": {"api_key"}}


def _tokens_estimados(text: str) -> int:
    """Tokens de `text` tirando por alto, sin cargar el tokenizador del modelo.

    Cada cifra y cada signo cuenta uno, y las palabras uno por cada cinco letras: dividir los
    caracteres por un número fijo se quedaba corto en las tablas y se pasaba en los textos.
    """
    palabras = sum((len(w) + 4) // 5 for w in re.findall(r"[^\W\d_]+", text))
    return palabras + len(re.findall(r"\d|_|[^\w\s]|\n", text))


def _hueco(prompt: Prompt, ctx: Any) -> int:
    """Tokens que quedan en un contexto de `ctx` para contestar a `prompt`.

    Para `STRICT_CONTEXT_ENGINES`, cuyo contexto por defecto (4096) es menor que el tope de
    un problema con desarrollo.
    """
    try:
        ctx = int(ctx or 0)
    except (TypeError, ValueError):
        ctx = 0
    if ctx <= 0:
        return sys.maxsize
    entrada = _tokens_estimados(f"{prompt.system}\n{_prompt_user_text(prompt)}")
    # 128 para la plantilla de chat y el error de la estimación; una imagen ronda los 1000.
    return max(16, ctx - entrada - 128 - (1000 if prompt.image else 0))


class BenchmarkRequest(BaseModel):
    engine: str
    model: str
    quant: str = "Q4_K_M"
    prompts: list[str] = Field(default_factory=lambda: ["reasoning", "code", "summary", "chat"])
    auto: bool = True  # bootstrap automático del motor + descarga del modelo
    keep_alive: bool = False  # si True, no detiene el motor al terminar
    base_url: str | None = None  # override manual (si auto=false)
    api_key: str | None = None
    sampling: dict[str, Any] = Field(default_factory=DEFAULT_SAMPLING.copy)
    engine_opts: dict[str, Any] = Field(default_factory=dict)
    notes: str = ""
    local_path: str | None = None  # ruta directa a un GGUF local (salta descarga HF)
    # Evaluación de calidad. mode: "heuristic" (default) | "self" (el motor local se
    # autoevalúa) | "api" (juez OpenAI-compatible externo). Para "api": base_url, model, api_key.
    judge: dict[str, Any] = Field(default_factory=dict)

    @field_validator("base_url")
    @classmethod
    def _check_base_url(cls, v):
        _validate_base_url(v)
        return v

    @field_validator("local_path")
    @classmethod
    def _check_local_path(cls, v):
        if v is None:
            return v
        if not v.lower().endswith(".gguf"):
            raise ValueError("local_path must point to a .gguf file")
        # Rechaza rutas UNC (\\host\share o //host/share) y bytes nulos: en Windows, abrir
        # una UNC a un host atacante filtra el hash NTLM del usuario. Solo rutas locales.
        if v.startswith("\\\\") or v.startswith("//") or "\x00" in v:
            raise ValueError("local_path cannot be a UNC path nor contain null bytes")
        return v

    @field_validator("engine_opts")
    @classmethod
    def _check_engine_opts(cls, v):
        _KV_VALID = {"f16", "q8_0", "q4_0", "q4_1", "q5_0", "q5_1", "iq4_nl"}
        for key in ("kvCacheK", "kvCacheV", "kvCache"):
            val = v.get(key)
            if val is not None and val not in _KV_VALID:
                raise ValueError(f"engine_opts.{key}={val!r} invalid. Allowed values: {_KV_VALID}")
        _INT_BOUNDS = {
            "contextLen": (256, 131_072),
            "threads": (1, 512),
            "batchSize": (64, 32_768),
            "ubatchSize": (64, 8_192),
            "moeOffload": (0, 1_000),
            "cacheReuse": (0, 131_072),
        }
        for key, (lo, hi) in _INT_BOUNDS.items():
            val = v.get(key)
            if val is not None:
                try:
                    ival = int(val)
                except (TypeError, ValueError):
                    raise ValueError(f"engine_opts.{key} must be an integer")
                if not (lo <= ival <= hi):
                    raise ValueError(f"engine_opts.{key}={ival} out of range [{lo}, {hi}]")
        return v

    @field_validator("judge")
    @classmethod
    def _check_judge(cls, v):
        # Si el juez es una API externa, su base_url pasa por el MISMO allowlist anti-SSRF
        # que base_url (lleva la API key en Authorization). Rechazo temprano en el borde.
        if isinstance(v, dict) and v.get("mode") == "api":
            _validate_base_url(v.get("base_url"))
        return v

    @model_validator(mode="after")
    def _quita_muestreo_por_defecto(self):
        """Aquí, y no al enviar, para que el Historial guarde lo que se mandó de verdad."""
        if self.engine in FIXED_SAMPLING:
            self.sampling = {k: v for k, v in self.sampling.items() if DEFAULT_SAMPLING.get(k) != v}
        return self


class ResultPayload(BaseModel):
    model_id: str
    prompt_id: str
    tps: float  # decode tok/s — MEDIANA de n_samples (no una sola muestra)
    ttft_ms: int  # TTFT ms — MEDIANA de n_samples
    vram_gb: float
    ram_gb: float
    quality: float
    cost: float
    ctx_used: int
    raw_output: str
    error: str = ""
    prefill_tps: float = 0.0  # tok/s de prefill (procesamiento de prompt), mediana
    tps_std: float = 0.0  # desviación estándar del decode tok/s entre muestras
    ttft_std: float = 0.0  # desviación estándar del TTFT (ms) entre muestras
    n_samples: int = 1  # nº de muestras medidas (warmup excluido)
    # Con qué versión del prompt y qué scorer se obtuvo la nota: sin esto, dos filas del
    # mismo `prompt_id` pueden ser respuestas a preguntas distintas (pasó de verdad).
    prompt_version: int = 1
    scorer: str = ""


from core.bench.scoring import (  # noqa: E402, F401
    _QUALITY_STOP,
    _q_tokens,
    _q_content,
    _q_numbers,
    _q_repetition_penalty,
    _q_fbeta,
    _q_norm,
    _quality_keywords,
    _num_spans,
    _check_passes,
    _quality_checks,
    _failed_checks,
    _quality_heuristic,
)


from core.bench.code_exec import (  # noqa: E402, F401
    _extract_code,
    _quality_code,
    code_exec_enabled,
)
from core.bench.engine_wait import (  # noqa: E402, F401
    _causa_de_muerte,
    wait_engine_ready as _wait_engine_ready,
)


# Rúbrica en inglés y en un único mensaje de usuario (sin `system`): probado contra
# modelos pequeños (incluso 1B), este formato QUESTION/ANSWER + "Return only the score
# as a number from 0 to 100" es el que discrimina de forma fiable bien/mal. Meter la
# instrucción en `system` o reformularla hacía que modelos débiles colapsaran a 0.
def _build_judge_user(prompt: Prompt, output: str) -> str:
    parts = [
        "You are grading an AI assistant answer. Give an integer quality score from "
        "0 (terrible, empty or wrong) to 100 (perfect: correct, complete and relevant). "
        "Be strict and penalize hallucinations and incompleteness.",
        f"QUESTION: {prompt.prompt.strip()}",
    ]
    if prompt.reference:
        parts.append(f"REFERENCE (a guide, not literal): {prompt.reference.strip()}")
    parts.append(f"ANSWER: {output.strip()[:6000]}")
    parts.append("Return only the score as a number from 0 to 100:")
    return "\n".join(parts)


def _parse_judge_score(content: str) -> float | None:
    """Primer entero en rango 0-100 de la respuesta del juez (robusto ante texto extra).

    Captura cada número como una secuencia MÁXIMA de dígitos (`\\d+`), no troceada. Con
    `\\d{1,3}` un número fuera de rango se partía en un sub-token válido — "1500" daba
    "150"+"0" → 0.0 (nota falsa baja) y "1000" daba "100"+"0" → 100.0 (nota falsa
    perfecta) — silenciando la heurística con una nota inventada. Ahora un número de 4+
    dígitos se ve entero, queda fuera de [0,100] y se salta correctamente.
    """
    for tok in re.findall(r"\d+", content or ""):
        n = int(tok)
        if 0 <= n <= 100:
            return float(n)
    return None


def _adapta_a_openai(base_url: str, body: dict[str, Any]) -> dict[str, Any]:
    """OpenAI rechaza `max_tokens` en los modelos que razonan; el resto no conoce el nuevo."""
    if urlparse(base_url).hostname == "api.openai.com":
        body["max_completion_tokens"] = body.pop("max_tokens")
    return body


async def _llm_judge_score(
    prompt: Prompt,
    output: str,
    base_url: str,
    model: str,
    headers: dict[str, str],
    engine: str = "",
) -> float | None:
    """Pide a un LLM-juez (endpoint OpenAI-compatible) que puntúe la respuesta 0-100.

    Devuelve el score o None si falla / no devuelve número (el llamador cae a la heurística).
    """
    if not output.strip():
        return 0.0
    url = f"{base_url.rstrip('/')}/v1/chat/completions"
    body = {
        "model": model,
        "messages": [{"role": "user", "content": _build_judge_user(prompt, output)}],
        "max_tokens": 16 + (API_THINKING_TOKENS if engine in API_ENGINES else 0),
        "stream": False,
        **NO_THINKING.get(engine, {}),
    }
    if engine not in FIXED_SAMPLING:
        body["temperature"] = 0.0
    body = _adapta_a_openai(base_url, body)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(90.0, connect=10.0)) as client:
            resp = await client.post(url, json=body, headers=headers)
            resp.raise_for_status()
            data = resp.json()
        content = (data.get("choices") or [{}])[0].get("message", {}).get("content", "") or ""
    except Exception as e:
        logger.warning(f"LLM-judge falló: {e}")
        return None
    return _parse_judge_score(content)


async def _agotar(lines: AsyncIterator[str]) -> None:
    """Lee el final de la respuesta para que la conexión vuelva al pool y se reutilice.

    Con un límite corto: la medición no puede depender de que el servidor cierre bien.
    """
    try:
        async with asyncio.timeout(0.5):
            async for _ in lines:
                pass
    except (TimeoutError, httpx.HTTPError):
        pass


async def _stream_openai_chat(
    base_url: str,
    model_id_for_engine: str,
    prompt: Prompt,
    sampling: dict[str, Any],
    headers: dict[str, str],
    client: httpx.AsyncClient,
    extra: dict[str, Any] | None = None,
) -> AsyncIterator[tuple[str, Any]]:
    url = f"{base_url.rstrip('/')}/v1/chat/completions"
    body = _adapta_a_openai(
        base_url, {**(extra or {}), **_build_chat_body(model_id_for_engine, prompt, sampling)}
    )

    first = True
    async with client.stream("POST", url, json=body, headers=headers) as resp:
        if resp.status_code >= 400:
            text = await resp.aread()
            raise RuntimeError(f"HTTP {resp.status_code}: {text.decode(errors='replace')[:500]}")
        lines = resp.aiter_lines()
        async for line in lines:
            if not line:
                continue
            if line.startswith("data: "):
                payload = line[6:].strip()
                if payload == "[DONE]":
                    await _agotar(lines)
                    break
                try:
                    chunk = json.loads(payload)
                except json.JSONDecodeError:
                    continue
                choice = (chunk.get("choices") or [{}])[0]
                delta = choice.get("delta") or {}
                content = delta.get("content") or ""
                # llama.cpp y SGLang lo llaman `reasoning_content`; vLLM y Ollama, `reasoning`.
                # OpenAI no lo manda: se nota en que agota el tope sin haber escrito nada.
                sin_sitio = first and not content and choice.get("finish_reason") == "length"
                if delta.get("reasoning_content") or delta.get("reasoning") or sin_sitio:
                    yield ("reasoning", None)
                if content:
                    if first:
                        yield ("first_token", content)
                        first = False
                    else:
                        yield ("token", content)
                if not first and choice.get("finish_reason") == "length":
                    yield ("cut", None)
                # llama-server adjunta su medición INTERNA exacta en el chunk final
                # (predicted_per_second/prompt_per_second). Es mucho más precisa que
                # cronometrar desde el cliente (sin jitter de HTTP por token).
                tmg = chunk.get("timings")
                if tmg:
                    yield ("timings", tmg)
    yield ("done", None)


def _build_anthropic_body(
    model_id: str, prompt: Prompt, sampling: dict[str, Any]
) -> dict[str, Any]:
    """Body para la API NATIVA de Anthropic (/v1/messages): `system` va aparte (no como
    rol), `max_tokens` es obligatorio, y las imágenes son bloques {type:image, source:base64}.
    NO es OpenAI-compatible. Extraído para testearlo sin red."""
    text = _prompt_user_text(prompt)
    if prompt.image:
        mime, b64 = _image_b64(prompt.image)
        content: Any = [
            {"type": "text", "text": text},
            {"type": "image", "source": {"type": "base64", "media_type": mime, "data": b64}},
        ]
    else:
        content = text
    body: dict[str, Any] = {
        "model": model_id,
        "max_tokens": sampling.get("max_tokens", prompt.target_tokens),
        "messages": [{"role": "user", "content": content}],
        "stream": True,
    }
    if prompt.system:
        body["system"] = prompt.system
    for k in ("temperature", "top_p", "top_k"):  # Anthropic acepta este subconjunto
        if k in sampling:
            body[k] = sampling[k]
    return body


async def _stream_anthropic_chat(
    base_url: str,
    model_id_for_engine: str,
    prompt: Prompt,
    sampling: dict[str, Any],
    headers: dict[str, str],
    client: httpx.AsyncClient,
) -> AsyncIterator[tuple[str, Any]]:
    """Streaming de la API nativa de Anthropic. Endpoint `/v1/messages`, auth `x-api-key`
    + `anthropic-version`, y eventos SSE distintos (content_block_delta.delta.text)."""
    url = f"{base_url.rstrip('/')}/v1/messages"
    body = _build_anthropic_body(model_id_for_engine, prompt, sampling)
    first = True
    async with client.stream("POST", url, json=body, headers=headers) as resp:
        if resp.status_code >= 400:
            text = await resp.aread()
            raise RuntimeError(f"HTTP {resp.status_code}: {text.decode(errors='replace')[:500]}")
        lines = resp.aiter_lines()
        async for line in lines:
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if not payload:
                continue
            try:
                evt = json.loads(payload)
            except json.JSONDecodeError:
                continue
            etype = evt.get("type")
            if etype == "content_block_delta":
                text = (evt.get("delta") or {}).get("text") or ""
                if text:
                    if first:
                        yield ("first_token", text)
                        first = False
                    else:
                        yield ("token", text)
            elif etype == "message_delta":
                motivo = (evt.get("delta") or {}).get("stop_reason")
                if motivo == "refusal":
                    raise RuntimeError("the model declined to answer")
                if motivo == "max_tokens":
                    yield ("reasoning" if first else "cut", None)
            elif etype == "error":
                # Error a mitad de stream (rate limit, overloaded…). NO tragarlo:
                # propagarlo para que el run se marque como error real, no como
                # salida vacía atribuida erróneamente al modelo/KV.
                msg = (evt.get("error") or {}).get("message") or "unknown error"
                raise RuntimeError(f"Anthropic stream error: {msg}")
            elif etype == "message_stop":
                await _agotar(lines)
                break
    yield ("done", None)


def _opts_pedidas(engine_opts: dict[str, Any] | None) -> dict[str, Any]:
    """Opciones de motor que el usuario ha fijado, sin los huecos vacíos del formulario."""
    return {k: v for k, v in (engine_opts or {}).items() if v is not None and v != ""}


def _ocupado_por_serve(loaded: dict[str, Any]) -> RuntimeError:
    return RuntimeError(
        f"llama.cpp is busy: the Serve tab is serving {loaded.get('model')} "
        f"({loaded.get('quant')}). Stop it there before benchmarking another model "
        f"or configuration."
    )


class BenchmarkRunner:
    """Orquesta una corrida con bootstrap automático y eventos SSE vía asyncio.Queue."""

    def __init__(self, req: BenchmarkRequest):
        self.req = req
        self.run_id = uuid.uuid4().hex[:12]
        # Acotada para no crecer sin límite si el cliente SSE se desconecta a
        # mitad de run. `emit` descarta el evento más viejo cuando está llena.
        self.queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=2000)
        self.results: list[ResultPayload] = []
        # Config que de verdad se ejecutó. Con `auto=true` el usuario no manda ctx ni KV: los
        # decide el planificador al arrancar el motor, y hasta ahora ese resultado solo salía
        # en el log en vivo y se perdía. En el Historial, las columnas KV y CTX de la
        # comparación salían vacías (`—`) en TODAS las runs automáticas, que son casi todas:
        # justo los dos campos que dicen con qué configuración se midió. `api/benchmark.py`
        # lo funde en `opts_json.engine_opts` al persistir.
        self.resolved_opts: dict[str, Any] = {}
        self.hw = detect_hardware()
        self.is_api = req.engine in API_ENGINES
        self.base_url = req.base_url or DEFAULT_BASE_URLS.get(req.engine)
        self._owns_engine = False
        self.cancelled = asyncio.Event()
        # Cómo terminó: running | done | error | cancelled. Es lo que se guarda en el
        # Historial; antes se escribía `done` pasara lo que pasara.
        self.outcome = "running"
        self.error = ""
        self.total = 0  # prompts que se van a ejecutar, tras filtrar los que no aplican
        # Un solo cliente HTTP para todas las pasadas: abrir una conexión en cada una metía
        # el apretón de manos (TLS incluido en las APIs) dentro del TTFT.
        self._client: httpx.AsyncClient | None = None

    def cancel(self) -> None:
        self.cancelled.set()

    async def emit(self, evt: dict[str, Any]) -> None:
        # Nunca bloquear al productor: si la cola está llena (consumidor SSE lento
        # o desconectado), descartamos el evento más viejo. Así el log en vivo
        # conserva siempre lo más reciente y el `_eof` final puede entregarse.
        if self.queue.full():
            try:
                self.queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        self.queue.put_nowait(evt)

    async def _finish(self, *, error: str = "", cancelled: bool = False) -> None:
        if self.cancelled.is_set():
            # Un fallo provocado por la propia parada no es un error de la medición.
            error, cancelled = "", True
        self.outcome = "error" if error else "cancelled" if cancelled else "done"
        self.error = error
        evt: dict[str, Any] = {"type": "done", "run_id": self.run_id, "cancelled": cancelled}
        if error:
            evt["error"] = error
        await self.emit(evt)

    async def run(self) -> None:
        if not self.is_api and not self.cancelled.is_set():
            # Quien llega aquí ya tiene el turno de los benchmarks: si aun así hay alguien
            # usando la GPU, es una medida de calidad, y las dos saldrían falseadas.
            if ocupado := native_runtime.engine_in_use():
                await self.emit({"type": "log", "level": "error", "text": ocupado})
                await self._finish(error=f"{ocupado} Stop it or wait for it to finish.")
                await self.emit({"type": "_eof"})
                return
            if servido := native_runtime.served_elsewhere(self.req.engine):
                await self._finish(
                    error=f"The Serve tab is serving {servido} on the same GPU. Stop it there first."
                )
                await self.emit({"type": "_eof"})
                return
        uso = (
            nullcontext()
            if self.is_api
            else native_runtime.in_use(self.req.engine, "A benchmark is running.")
        )
        with uso:
            async with httpx.AsyncClient(timeout=httpx.Timeout(180.0, connect=10.0)) as client:
                self._client = client
                await self._run()

    async def _run(self) -> None:
        try:
            if self.cancelled.is_set():
                # Se paró mientras esperaba turno: no tocar el motor que usa la otra run.
                await self._finish(cancelled=True)
                return
            prompts = [p for p in (get_prompt(pid) for pid in self.req.prompts) if p]
            # Gating de visión: un prompt con imagen necesita un modelo multimodal (con
            # mmproj) en local. Para APIs lo dejamos pasar (gpt-4o etc. son multimodales).
            can_vision = supports_vision(
                self.req.engine, get_model(self.req.model), self.req.local_path
            )
            code_exec = code_exec_enabled()
            kept: list[Prompt] = []
            for p in prompts:
                if p.image and not can_vision:
                    await self.emit(
                        {
                            "type": "log",
                            "level": "warn",
                            "text": f"Prompt '{p.id}' (image) skipped: "
                            f"{self.req.model} is not a vision model",
                        }
                    )
                    continue
                # Estado honesto: si la ejecución de código está desactivada, OMITIMOS el
                # prompt de código en vez de puntuarlo 0 (un 0 falso se confundiría con un
                # fallo del modelo). El default es ON (con sandbox); esto solo aplica si el
                # usuario puso INFERBENCH_CODE_EXEC=0.
                if p.code_tests and not code_exec:
                    await self.emit(
                        {
                            "type": "log",
                            "level": "warn",
                            "text": f"Prompt '{p.id}' (code) skipped: code execution "
                            f"disabled (INFERBENCH_CODE_EXEC=0). Not scored as 0 "
                            f"to avoid confusing it with a failure.",
                        }
                    )
                    continue
                kept.append(p)

            # Si el filtrado se los ha llevado TODOS, esto ya no es un run: es un error.
            # Antes se seguía adelante, se arrancaba el motor y se emitía `done` sin un solo
            # `result` ni error — desde fuera parecía que el benchmark "había ido bien" pero
            # no aparecía nada. Es justo el síntoma de "no puedo lanzar modelos de visión".
            if not kept:
                omitidos = ", ".join(p.id for p in prompts)
                msg = (
                    f"No prompt can run with this combination (skipped: {omitidos}). "
                    f"Image prompts need a vision model: from the catalog, one tagged `vision`; "
                    f"from disk, a .gguf with its mmproj in the same folder."
                    if prompts
                    else f"None of the requested prompts exist: {', '.join(self.req.prompts) or '-'}."
                )
                await self.emit({"type": "log", "level": "error", "text": msg})
                await self._finish(error=msg)
                return

            prompts = kept
            self.total = len(prompts)
            await self.emit({"type": "start", "run_id": self.run_id, "total": len(prompts)})

            if self.req.auto and not self.is_api:
                try:
                    await self._bootstrap()
                except asyncio.CancelledError:
                    await self.emit(
                        {
                            "type": "log",
                            "level": "warn",
                            "text": "Download/installation cancelled by the user",
                        }
                    )
                    await self._finish(cancelled=True)
                    return
                except Exception as e:
                    logger.exception("bootstrap failed")
                    await self.emit({"type": "log", "level": "error", "text": f"Bootstrap: {e}"})
                    await self._finish(error=str(e) or type(e).__name__)
                    return

            if self.cancelled.is_set():
                await self.emit(
                    {"type": "log", "level": "warn", "text": "Cancelled before starting"}
                )
                await self._finish(cancelled=True)
                return

            # APIs: si el request no trae key, usar la guardada en el keyring del SO.
            if self.is_api and not self.req.api_key:
                self.req.api_key = secrets.get_key(self.req.engine)

            headers = {"Content-Type": "application/json"}
            if self.req.api_key:
                if self.req.engine == "anthropic":  # API nativa: auth distinta a OpenAI
                    headers["x-api-key"] = self.req.api_key
                    headers["anthropic-version"] = "2023-06-01"
                else:
                    headers["Authorization"] = f"Bearer {self.req.api_key}"

            for prompt in prompts:
                if self.cancelled.is_set():
                    await self.emit({"type": "log", "level": "warn", "text": "Benchmark cancelled"})
                    break
                await self._run_one(prompt, headers)

            if self.cancelled.is_set():
                await self._finish(cancelled=True)
            elif self.results and all(r.error for r in self.results):
                # Ni un prompt ha salido bien: esto no es una medición terminada.
                await self._finish(error=self.results[0].error)
            else:
                await self._finish()
        except Exception as e:
            logger.exception("benchmark failed")
            await self.emit({"type": "log", "level": "error", "text": f"Fatal: {e}"})
            await self._finish(error=str(e) or type(e).__name__)
        finally:
            if self._owns_engine and (not self.req.keep_alive or self.cancelled.is_set()):
                try:
                    await self.emit({"type": "log", "level": "info", "text": "Stopping engine…"})
                    # engine.stop() cubre ambos runtimes: nativo (llamacpp/ollama) y Docker
                    # (vllm/sglang/tgi). Usar native_runtime.stop directamente dejaba el
                    # contenedor Docker corriendo y ocupando la GPU tras el benchmark.
                    from engines import registry

                    # stop() Docker es bloqueante (hasta ~10s); en un hilo para no congelar
                    # el event loop justo en la cancelación/teardown.
                    await asyncio.to_thread(registry.get_engine(self.req.engine).stop)
                    native_runtime.set_loaded(self.req.engine, None)
                except Exception as e:
                    # No relanzar: el run ya terminó y este teardown es best-effort, pero
                    # silenciarlo del todo escondería un motor/contenedor zombi ocupando GPU.
                    logger.warning(f"Failed to stop engine {self.req.engine} after run: {e}")
            # Con emit y no con `put`: con la cola llena y sin nadie leyendo, `put` esperaba
            # para siempre con el lock del motor tomado.
            await self.emit({"type": "_eof"})

    async def _bootstrap(self) -> None:
        """Asegura: binario/imagen + modelo + motor corriendo. Dispatcha por motor."""
        if self.req.engine == "llamacpp":
            await self._bootstrap_llamacpp()
        elif self.req.engine == "ollama":
            await self._bootstrap_ollama()
        elif self.req.engine in ("vllm", "sglang", "tgi"):
            await self._bootstrap_docker_engine()
        else:
            raise RuntimeError(f"Bootstrap not supported for engine: {self.req.engine}")

    async def _bootstrap_ollama(self) -> None:
        """Asegura Ollama instalado, daemon corriendo, modelo descargado."""
        if not ollama_manager.is_installed():
            url = ollama_manager.installer_url() or "https://ollama.com/download"
            raise RuntimeError(f"Ollama is not installed. Download it from {url} and try again.")

        # Daemon
        if not await ollama_manager.is_running():
            await self.emit({"type": "log", "level": "info", "text": "Starting Ollama daemon…"})
            await ollama_manager.ensure_running(timeout=30.0)
            await self.emit({"type": "log", "level": "success", "text": "Ollama daemon running"})
        else:
            await self.emit(
                {"type": "log", "level": "info", "text": "Reusing already-running Ollama"}
            )

        # Modelo
        model = get_model(self.req.model)
        tag = (model and model.ollama_tag) or self.req.model
        if not tag or ":" not in tag and not (model and model.ollama_tag):
            raise RuntimeError(f"No Ollama tag for {self.req.model}. Use a tag like 'llama3.2:1b'.")

        if not await ollama_manager.has_model(tag):
            await self.emit(
                {"type": "log", "level": "info", "text": f"Downloading Ollama model: {tag}"}
            )

            async def progress(evt):
                await self.emit({"type": "model.download", **evt})

            await ollama_manager.pull_model(tag, progress=progress, cancel_event=self.cancelled)
            await self.emit({"type": "log", "level": "success", "text": f"Model ready: {tag}"})
        else:
            await self.emit(
                {"type": "log", "level": "info", "text": f"Model already downloaded: {tag}"}
            )

        # Reescribir el campo model con el tag para que /v1/chat/completions lo acepte
        self.req.model = tag
        self.base_url = ollama_manager.OLLAMA_BASE_URL
        await self.emit({"type": "engine.ready", "base_url": self.base_url})

    async def _bootstrap_docker_engine(self) -> None:
        """Arranca vLLM/SGLang/TGI vía Docker, con HF model id."""
        from engines import registry

        engine = registry.get_engine(self.req.engine)
        port = engine.meta.default_port

        d = docker_mgr.availability()
        if not d.get("available"):
            raise RuntimeError(
                f"Docker not available: {d.get('reason', '')}. "
                f"Required for {self.req.engine}. Start Docker Desktop."
            )

        model = get_model(self.req.model)
        hf_id = (model and model.hf_repo) or self.req.model
        if not hf_id:
            raise RuntimeError(f"No HF repo for {self.req.model}")

        # Si ya está corriendo el contenedor con el mismo modelo, reusa
        loaded = native_runtime.get_loaded(self.req.engine)
        st = engine.status()
        pedido = {
            "model": hf_id,
            "quant": self.req.quant,
            "opts": _opts_pedidas(self.req.engine_opts),
        }
        self.resolved_opts = {"contextLen": self.req.engine_opts.get("contextLen") or 4096}
        if st and st.state == "running" and loaded == pedido:
            await self.emit(
                {
                    "type": "log",
                    "level": "info",
                    "text": f"Reusing {self.req.engine} with {hf_id}",
                }
            )
        else:
            if st and st.state == "running":
                await self.emit({"type": "log", "level": "info", "text": "Restarting container…"})
                await asyncio.to_thread(engine.stop)

            from engines.base import StartRequest as EngineStartRequest

            # La fracción de VRAM la fija y ACOTA cada motor en su build_command/
            # build_environment vía hardware.safe_gpu_fraction() (reserva margen para el
            # display → no satura la pantalla). Aquí solo pasamos lo que el usuario pidiera
            # explícitamente; el motor lo capa a lo seguro. El guard de _start_docker rechaza
            # el arranque si no cabe nada de forma segura.
            user_opts = dict(self.req.engine_opts)
            extra_env: dict[str, str] = {}

            ereq = EngineStartRequest(
                runtime="docker",
                gpu=True,
                extra_env=extra_env,
                engine_opts={
                    "hf_model_id": hf_id,
                    "contextLen": self.req.engine_opts.get("contextLen") or 4096,
                    # Los quants GGUF (Q8_0/Q4_K_M…) NO son métodos válidos de vLLM/SGLang/TGI.
                    # Solo se pasa si es un método que el motor entiende; si no, fp16 sin cuantizar.
                    "quant": (
                        self.req.quant
                        if self.req.quant.lower() in {"awq", "gptq", "fp8", "bitsandbytes", "eetq"}
                        else None
                    ),
                    **user_opts,
                },
            )
            _check_docker_vram_budget(model, self.req.quant, engine.meta.id)
            await self.emit(
                {
                    "type": "log",
                    "level": "info",
                    "text": f"Starting container {engine.meta.image} with model {hf_id}…",
                }
            )
            await self.emit(
                {
                    "type": "engine.start",
                    "binary": engine.meta.image,
                    "args": engine.build_command(ereq),
                }
            )
            await engine.start(ereq)
            native_runtime.set_loaded(self.req.engine, pedido)
            self._owns_engine = True

        self.base_url = f"http://127.0.0.1:{port}"
        # Para vLLM y similares, el field "model" en el request DEBE ser el hf_id
        self.req.model = hf_id

        await self.emit(
            {
                "type": "log",
                "level": "info",
                "text": "Waiting for engine to be ready (may take several minutes on first start)…",
            }
        )
        await _wait_engine_ready(
            self.base_url, timeout=600.0, container=self.req.engine, cancelled=self.cancelled
        )
        await self.emit({"type": "engine.ready", "base_url": self.base_url})

    async def _bootstrap_llamacpp(self) -> None:
        """Asegura: binario nativo + modelo GGUF + motor corriendo."""
        model = get_model(self.req.model)
        if model is None:
            # GGUF local descubierto por el usuario: su `model` es un id sintético
            # (derivado del nombre del fichero) que NO está en el catálogo. No es un error: derivamos un
            # Model sintético de la metadata del propio GGUF para que el optimizer/plan
            # puedan calcular ctx/ngl. Sin local_path sí es un fallo real.
            if self.req.local_path:
                model = self._synthetic_local_model(Path(self.req.local_path))
            else:
                raise RuntimeError(f"Unknown model: {self.req.model}")

        # 1. Binario nativo + DLLs CUDA si aplica
        # install_llamacpp es idempotente: descarga solo lo que falte (binario y/o cudart), o
        # una versión nueva si la instalada es anterior a la que pide el modelo.
        async def bin_progress(evt):
            await self.emit({"type": "engine.install", **evt})

        build = model.min_llamacpp
        if not await asyncio.to_thread(binary_manager.llamacpp_ready, build):
            text = "Preparing llama.cpp…"
            if binary_manager.llamacpp_fully_installed():
                text = f"{model.name} needs llama.cpp b{build} or newer: updating…"
            loaded = native_runtime.get_loaded("llamacpp") or {}
            if native_runtime.status("llamacpp").state == "running" and loaded.get("served"):
                raise _ocupado_por_serve(loaded)
            await self.emit({"type": "log", "level": "info", "text": text})
            await binary_manager.install_llamacpp(
                progress=bin_progress,
                cancel_event=self.cancelled,
                min_build=build,
                before_swap=lambda: asyncio.to_thread(native_runtime.stop, "llamacpp"),
            )
            await self.emit({"type": "log", "level": "success", "text": "Binary ready"})
        binary = binary_manager.llamacpp_binary_path()
        await asyncio.to_thread(binary_manager.check_arch, model.arch, model.name)

        # 2. Modelo GGUF — opción A: ruta local explícita
        if self.req.local_path:
            local = Path(self.req.local_path)
            if not local.exists():
                raise RuntimeError(f"Local path does not exist: {local}")
            gguf_path = local
            await self.emit(
                {"type": "log", "level": "success", "text": f"Local model: {local.name}"}
            )
            # Visión: busca un mmproj hermano en la misma carpeta (no se descarga para locales)
            mmproj_local = _find_local_mmproj(local.parent)
            if model.is_vision and not mmproj_local:
                await self.emit(
                    {
                        "type": "log",
                        "level": "warn",
                        "text": "Vision model without mmproj in the folder; will run as text",
                    }
                )
            await self._start_engine_with_path(model, gguf_path, binary, mmproj_local)
            return
        # Opción B: descarga desde HF
        if not model.hf_gguf:
            raise RuntimeError(
                f"Model {model.id} has no HF GGUF source. Select another or pass local_path/base_url."
            )
        if not model_manager.gguf_installed(model, self.req.quant):
            size_hint_gb = compat.get_model_size_gb(model, self.req.quant)
            await self.emit(
                {
                    "type": "log",
                    "level": "info",
                    "text": f"Downloading GGUF {self.req.quant} (~{size_hint_gb:.1f}GB)…",
                }
            )

            async def model_progress(evt):
                await self.emit({"type": "model.download", **evt})

            try:
                await model_manager.ensure_gguf(
                    model, self.req.quant, progress=model_progress, cancel_event=self.cancelled
                )
            except RuntimeError as e:
                # Probable: cuantización inexistente. Reintentar con Q4_K_M, si la hay.
                ficheros = model.hf_gguf.files if model.hf_gguf else {}
                if self.req.quant != "Q4_K_M" and (not ficheros or "Q4_K_M" in ficheros):
                    await self.emit(
                        {
                            "type": "log",
                            "level": "warn",
                            "text": f"{e} — falling back to Q4_K_M",
                        }
                    )
                    self.req.quant = "Q4_K_M"
                    await model_manager.ensure_gguf(
                        model, self.req.quant, progress=model_progress, cancel_event=self.cancelled
                    )
                else:
                    raise
        gguf_path = model_manager.gguf_path(model, self.req.quant)
        await self.emit({"type": "log", "level": "success", "text": f"Model: {gguf_path.name}"})

        # Visión: descarga el projector multimodal (mmproj) junto al modelo
        mmproj_path = await self._ensure_mmproj(model)

        await self._start_engine_with_path(model, gguf_path, binary, mmproj_path)

    def _synthetic_local_model(self, gguf_path: Path):
        """Construye un `Model` mínimo a partir de la metadata del GGUF local.

        Para GGUFs descubiertos por el usuario (fuera del catálogo): leemos arch, capas y
        dims del header del propio fichero para que el optimizer/`plan_llamacpp_run` calculen
        ctx/ngl con datos reales (no inventados). Si el header no se puede leer, caemos a
        valores conservadores. NO simula métricas — solo describe el modelo para el arranque.
        """
        from . import gguf_reader
        from .models_catalog import Model

        meta: dict[str, Any] = {}
        params = None
        try:
            raw = gguf_reader.read_gguf_metadata(gguf_path)
            meta = gguf_reader.summarize(raw)
            params = gguf_reader.estimate_param_count(raw)
        except Exception as e:  # header ilegible/corrupto: arranca con defaults conservadores
            logger.warning(f"No se pudo leer metadata del GGUF local {gguf_path.name}: {e}")
        params_b = round(params / 1e9, 2) if params else 7.0  # fallback prudente

        arch = meta.get("architecture") or "local"
        max_ctx = int(meta.get("context_length") or 8192)
        return Model(
            id=self.req.model,
            name=gguf_path.stem,
            family=arch,
            params_b=params_b,
            active_b=params_b,
            is_moe=False,
            size_base_gb=round(params_b * 2.0, 2) if params_b else 14.0,
            max_ctx=max_ctx,
            n_layer=meta.get("n_layer"),
            n_head=meta.get("n_head"),
            n_head_kv=meta.get("n_head_kv"),
            head_dim=meta.get("head_dim"),
            kv_bytes=meta.get("kv_bytes"),
        )

    async def _ensure_mmproj(self, model: Model) -> Path | None:
        """Descarga el mmproj (projector de visión) si el modelo lo necesita. Ruta o None.

        Falla suave: si la descarga del mmproj falla, se loguea y el modelo corre como
        texto (sin visión) en vez de abortar todo el benchmark.
        """
        if not (model and model.hf_gguf and model.hf_gguf.mmproj):
            return None
        if model_manager.mmproj_installed(model):
            return model_manager.mmproj_path(model)
        await self.emit(
            {"type": "log", "level": "info", "text": "Downloading vision projector (mmproj)…"}
        )

        async def mm_progress(evt):
            await self.emit({"type": "model.download", **evt})

        try:
            path = await model_manager.ensure_mmproj(
                model, progress=mm_progress, cancel_event=self.cancelled
            )
            if path:
                await self.emit(
                    {
                        "type": "log",
                        "level": "success",
                        "text": f"mmproj ready: {path.name} (vision enabled)",
                    }
                )
            return path
        except asyncio.CancelledError:
            raise
        except Exception as e:
            await self.emit(
                {
                    "type": "log",
                    "level": "warn",
                    "text": f"mmproj failed ({e}); the model will run as text",
                }
            )
            return None

    async def _start_engine_with_path(
        self, model: Model, gguf_path: Path, binary: Path, mmproj_path: Path | None = None
    ) -> None:
        """Arranca llama-server con el GGUF dado (ruta local) si no está ya corriendo.

        `mmproj_path` (opcional): projector de visión → arranca con --mmproj.
        """
        # 3. Motor: reusar si está corriendo CON el mismo modelo+quant+mmproj; si no, reiniciar
        st = native_runtime.status("llamacpp")
        loaded = native_runtime.get_loaded("llamacpp")
        opts = _opts_pedidas(self.req.engine_opts)
        # Lo que tiene que coincidir para reutilizar: el fichero (dos GGUF locales pueden
        # compartir id) y las opciones PEDIDAS. No el plan resuelto: depende de la VRAM
        # libre, que con el propio motor cargado siempre es menor.
        same_model = (
            loaded is not None
            and loaded.get("path") == str(gguf_path)
            and loaded.get("mmproj", False) == bool(mmproj_path)
            and loaded.get("opts") == opts
        )
        if st.state == "running" and loaded and loaded.get("served"):
            servido = loaded.get("resolved") or {}
            same_model = loaded.get("path") == str(gguf_path) and all(
                servido.get(k) == v for k, v in opts.items()
            )
            if not same_model:
                raise _ocupado_por_serve(loaded)
        if st.state == "running" and not same_model:
            await self.emit(
                {
                    "type": "log",
                    "level": "info",
                    "text": (
                        f"Restarting engine: loaded={loaded or 'unknown'} "
                        f"→ requested={self.req.model}/{self.req.quant}"
                    ),
                }
            )
            await asyncio.to_thread(native_runtime.stop, "llamacpp")
            st = native_runtime.status("llamacpp")

        if st.state == "running" and same_model:
            await self.emit(
                {
                    "type": "log",
                    "level": "info",
                    "text": f"Reusing engine with {loaded['model']}/{loaded['quant']}",
                }
            )
            self.resolved_opts = dict(loaded.get("resolved") or {})
            # Serve puede estar todavía cargándolo.
            await _wait_engine_ready(
                self.base_url, timeout=120.0, engine_id="llamacpp", cancelled=self.cancelled
            )
        else:
            # Config base del optimizer (para flags/MoE heurísticos)…
            optimal = get_optimal_config("llamacpp", model.id, self.hw)
            req_opts = self.req.engine_opts or {}

            # …pero ctx/ngl se calculan para el quant REAL y la KV efectiva que se corren
            # (no para el quant que el optimizer habría elegido). K y V pueden venir de un
            # preset de compresión del usuario (kvCacheK/kvCacheV) y nkvo = KV en RAM.
            kv_default = optimal.kv_cache or "f16"
            kv_k = req_opts.get("kvCacheK") or req_opts.get("kvCache") or kv_default
            kv_v = req_opts.get("kvCacheV") or req_opts.get("kvCache") or kv_default
            kv_in_ram = bool(req_opts.get("nkvo"))
            # El contexto manual del usuario manda, y las capas se calculan para él.
            ctx_pedido = req_opts.get("contextLen")
            plan = await asyncio.to_thread(
                plan_launch,
                compat.with_full_window(model) if req_opts.get("swaFull") else model,
                self.hw,
                quant=self.req.quant,
                kv_k=kv_k,
                kv_v=kv_v,
                kv_in_ram=kv_in_ram,
                ctx=max(256, int(ctx_pedido)) if ctx_pedido else None,
                extra_gb=mmproj_path.stat().st_size / 1024**3 if mmproj_path else 0.0,
            )
            ctx, ngl, ngl_mode, moe = plan.ctx, plan.ngl, plan.ngl_mode, plan.moe_offload
            presupuesto = plan.vram_budget_gb
            if presupuesto and presupuesto < self.hw.total_vram_gb - 0.5:
                # El usuario tiene que saber POR QUÉ su plan es más pequeño de lo que la
                # tarjeta promete: si no, parece que inferbench infrautiliza su GPU.
                await self.emit(
                    {
                        "type": "log",
                        "level": "warn",
                        "text": (
                            f"Planning with {presupuesto:.1f} GB of the "
                            f"{self.hw.total_vram_gb:.1f} GB on this GPU: other apps (the "
                            f"desktop) are using the rest. Context and GPU layers are sized to "
                            f"what is actually free. Close them, or set "
                            f"INFERBENCH_NATIVE_VRAM_MARGIN_GB, to use more."
                        ),
                    }
                )

            # Flags efectivas: base del optimizer, sobreescritas por engine_opts (sin duplicar).
            # KV cuantizada (≠ f16) REQUIERE flash attention en llama.cpp → forzar -fa on.
            kv_quantized = (kv_k != "f16") or (kv_v != "f16")
            fa = (
                bool(req_opts.get("flashAttn", optimal.flags.get("flashAttn", True)))
                or kv_quantized
            )
            # Las del optimizer valen para el modelo entero en la gráfica. Si parte va a la RAM
            # (otro programa ocupa la tarjeta), fijarla ahí ahoga al equipo.
            entero = ngl_mode == "all"
            mlock = bool(req_opts.get("mlock", entero and optimal.flags.get("mlock", False)))
            no_mmap = bool(req_opts.get("noMmap", entero and optimal.flags.get("noMmap", False)))
            cache_reuse = req_opts.get("cacheReuse", optimal.flags.get("cacheReuse"))
            n_threads = int(req_opts.get("threads", max(2, psutil.cpu_count(logical=False) or 4)))
            batch = int(req_opts.get("batchSize", 2048))
            ubatch = int(req_opts.get("ubatchSize", 512))

            # Deja constancia del plan REAL para que el Historial pueda decir con qué
            # configuración se midió (ver `resolved_opts` en __init__).
            self.resolved_opts = {
                "contextLen": ctx,
                "kvCacheK": kv_k,
                "kvCacheV": kv_v,
                "nkvo": kv_in_ram,
                "ngl": ngl,
                "nglMode": ngl_mode,
                "flashAttn": fa,
                "mlock": mlock,
                "noMmap": no_mmap,
                **({"moeOffload": moe} if moe else {}),
                **({"cacheReuse": cache_reuse} if cache_reuse else {}),
            }

            await self.emit(
                {
                    "type": "log",
                    "level": "info",
                    "text": (
                        f"Plan: quant={self.req.quant} ctx={ctx} ngl={ngl} ({ngl_mode}) "
                        f"KV={kv_k}/{kv_v}{' in RAM' if kv_in_ram else ''} "
                        f"fa={'on' if fa else 'off'}"
                    ),
                }
            )

            args = [
                "--host",
                native_runtime.engine_host(),
                "--port",
                "8080",
                "-m",
                str(gguf_path),
                "--alias",
                model.id,
                "-c",
                str(ctx),
                "-ngl",
                str(ngl),
                "-ctk",
                kv_k,
                "-ctv",
                kv_v,
                "-t",
                str(n_threads),
                "--batch-size",
                str(batch),
                "--ubatch-size",
                str(ubatch),
                "-fa",
                "on" if fa else "off",
            ]
            if mmproj_path:
                args += ["--mmproj", str(mmproj_path)]
            if moe:
                args += ["--n-cpu-moe", str(moe)]
            args += await asyncio.to_thread(
                native_runtime.memory_flags, binary, mlock=mlock, no_mmap=no_mmap
            )
            if cache_reuse:
                args += ["--cache-reuse", str(int(cache_reuse))]
            if kv_in_ram:
                args += ["--no-kv-offload"]
            if req_opts.get("swaFull"):
                args += ["--swa-full"]

            await self.emit({"type": "engine.start", "binary": str(binary), "args": args})
            await asyncio.to_thread(
                native_runtime.start, "llamacpp", exe=binary, args=args, port=8080
            )
            native_runtime.set_loaded(
                "llamacpp",
                {
                    "model": model.id,
                    "quant": self.req.quant,
                    "ctx": ctx,
                    "kv": f"{kv_k}/{kv_v}",
                    "mmproj": bool(mmproj_path),
                    "path": str(gguf_path),
                    "opts": opts,
                    "resolved": self.resolved_opts,
                },
            )
            self._owns_engine = True

            await self.emit(
                {"type": "log", "level": "info", "text": "Waiting for engine to be ready…"}
            )
            # `engine_id` para que, si llama-server se muere al arrancar (OOM de CUDA,
            # GGUF corrupto…), se aborte al instante con SU error en vez de esperar 120 s.
            await _wait_engine_ready(
                self.base_url, timeout=120.0, engine_id="llamacpp", cancelled=self.cancelled
            )
            await self.emit({"type": "engine.ready", "base_url": self.base_url})

    async def _one_pass(
        self,
        prompt: Prompt,
        headers: dict[str, str],
        model_for_engine: str,
        *,
        measure: bool,
        speed_only: bool = False,
    ) -> dict[str, Any]:
        """Una sola generación completa. Devuelve métricas crudas de ESA pasada.

        Usa los timings INTERNOS del motor (llama-server) cuando los expone — exactos, sin
        jitter de HTTP — y cae a la medición desde el cliente si no (APIs cloud, ollama…).
        `measure=False` es un warmup: no emite progreso y su resultado se descarta.
        `speed_only`: la respuesta no se va a puntuar, así que se corta en SPEED_PASS_TOKENS.
        """
        t0 = t_last = time.perf_counter()
        ttft_ms: int | None = None
        text_chunks: list[str] = []
        token_count = 0
        ram_peak = psutil.virtual_memory().used / (1024**3)
        vram_peak = gpu_used_gb()
        server_decode_tps: float | None = None
        server_prefill_tps: float | None = None
        error = ""
        reasoned = False
        cut = False

        # Anthropic tiene API propia (no OpenAI-compatible); el resto van por /v1/chat/completions
        sampling = self.req.sampling
        if self.is_api:
            sampling = {"max_tokens": prompt.target_tokens + API_THINKING_TOKENS, **sampling}
        else:
            tope = sampling.get("max_tokens") or prompt.target_tokens
            if speed_only:
                tope = min(tope, SPEED_PASS_TOKENS)
            if self.req.engine in STRICT_CONTEXT_ENGINES:
                tope = min(tope, _hueco(prompt, (self.resolved_opts or {}).get("contextLen")))
            sampling = {**sampling, "max_tokens": tope}
        args = (self.base_url, model_for_engine, prompt, sampling, headers, self._client)
        if self.req.engine == "anthropic":
            stream = _stream_anthropic_chat(*args)
        else:
            extra = dict(NO_THINKING.get(self.req.engine) or {})
            if self.req.engine == "llamacpp":
                # El warmup deja el prompt en la caché del motor: las pasadas medidas solo
                # procesaban su último token, y el prefill salía unas 20 veces más lento.
                extra["cache_prompt"] = False
            stream = _stream_openai_chat(*args, extra)
        try:
            async for kind, data in stream:
                if self.cancelled.is_set():
                    break
                now = time.perf_counter()
                if kind in ("first_token", "token"):
                    t_last = now
                if kind == "first_token":
                    ttft_ms = int((now - t0) * 1000)
                    if measure:
                        await self.emit({"type": "phase", "phase": "ttft", "ttft_ms": ttft_ms})
                        await self.emit({"type": "phase", "phase": "generate"})
                    text_chunks.append(data)
                    token_count += 1
                elif kind == "token":
                    text_chunks.append(data)
                    token_count += 1
                    if token_count % 8 == 0:
                        ram_peak = max(ram_peak, psutil.virtual_memory().used / (1024**3))
                        vram_peak = max(vram_peak, gpu_used_gb())
                        if measure:
                            elapsed = now - t0 - (ttft_ms or 0) / 1000.0
                            tps_now = (
                                (token_count - 1) / elapsed
                                if elapsed > 0 and token_count > 1
                                else 0.0
                            )
                            await self.emit(
                                {
                                    "type": "tokens",
                                    "current": token_count,
                                    "target": prompt.target_tokens,
                                    "tps_current": round(tps_now, 2),
                                }
                            )
                elif kind == "reasoning":
                    reasoned = True
                elif kind == "cut":
                    cut = True
                elif kind == "timings":
                    # Medición interna del motor: predicted = decode, prompt = prefill.
                    if isinstance(data, dict):
                        server_decode_tps = data.get("predicted_per_second")
                        server_prefill_tps = data.get("prompt_per_second")
                elif kind == "done":
                    break
        except Exception as e:
            error = str(e)
            if measure:
                await self.emit({"type": "log", "level": "error", "text": f"{prompt.id}: {error}"})

        gen_time = t_last - t0 - (ttft_ms or 0) / 1000.0
        # Decode tok/s preferido: el del motor (exacto). Fallback: cliente (tokens TRAS el
        # primero / tiempo TRAS el primero — el 1er token cuenta como TTFT, ya excluido).
        client_tps = (token_count - 1) / gen_time if gen_time > 0 and token_count > 1 else 0.0
        decode_tps = server_decode_tps if server_decode_tps else client_tps
        return {
            "ttft_ms": ttft_ms,
            "decode_tps": decode_tps,
            "prefill_tps": server_prefill_tps,  # None si el motor no lo expone
            "output": "".join(text_chunks),
            "token_count": token_count,
            "ram_peak": ram_peak,
            "vram_peak": vram_peak,
            "error": error,
            "reasoned": reasoned,
            "cut": cut,
        }

    async def _pass_or_cancel(self, *args: Any, **kw: Any) -> dict[str, Any] | None:
        """Una pasada que se corta en cuanto el usuario para la run (devuelve None).

        Sin esto, parar durante un prefill largo esperaba al primer token, y la pasada
        cortada a medias entraba en la mediana como si estuviera completa.
        """
        pasada = asyncio.create_task(self._one_pass(*args, **kw))
        parar = asyncio.create_task(self.cancelled.wait())
        try:
            await asyncio.wait({pasada, parar}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            parar.cancel()
            if not pasada.done():
                pasada.cancel()
        if self.cancelled.is_set():
            await asyncio.gather(pasada, return_exceptions=True)
            return None
        return pasada.result()

    async def _run_one(self, prompt: Prompt, headers: dict[str, str]) -> None:
        await self.emit(
            {
                "type": "phase",
                "model": self.req.model,
                "prompt": prompt.id,
                "phase": "load",
            }
        )

        if not self.base_url:
            err = f"No base_url for engine {self.req.engine}"
            await self.emit({"type": "log", "level": "error", "text": err})
            await self._record_error(prompt, err)
            return

        # Para motores OpenAI-compatible locales el `model` que pasamos en el body suele
        # ignorarse (sirve cualquier valor). Para APIs cloud, usamos el model_id directamente.
        model_for_engine = self.req.model

        # Warmup descartado (llena cachés/JIT del motor). Solo local: en APIs cloud costaría
        # tokens de verdad sin aportar — la latencia cloud no tiene caché frío local.
        if WARMUP_ENABLED and not self.is_api and not self.cancelled.is_set():
            await self.emit({"type": "phase", "phase": "warmup"})
            await self._pass_or_cancel(
                prompt, headers, model_for_engine, measure=False, speed_only=True
            )

        # N pasadas medidas → mediana + desviación. Si una falla, paramos (no insistir).
        samples: list[dict[str, Any]] = []
        last: dict[str, Any] | None = None
        for i in range(MEASURE_ITERS):
            if self.cancelled.is_set():
                break
            if MEASURE_ITERS > 1:
                await self.emit(
                    {"type": "phase", "phase": "sample", "iter": i + 1, "iters": MEASURE_ITERS}
                )
            res = await self._pass_or_cancel(
                prompt,
                headers,
                model_for_engine,
                measure=True,
                # A un modelo que razona, el tope lo cortaría antes de escribir nada que medir.
                speed_only=bool(samples) and not samples[0].get("reasoned"),
            )
            if res is None:
                break
            last = res
            if res["error"]:
                break
            samples.append(res)

        # Agregación de las muestras válidas.
        if samples:
            decode = [s["decode_tps"] for s in samples]
            ttfts = [s["ttft_ms"] for s in samples if s["ttft_ms"] is not None]
            prefills = [s["prefill_tps"] for s in samples if s["prefill_tps"]]
            tps = statistics.median(decode)
            tps_std = statistics.stdev(decode) if len(decode) > 1 else 0.0
            ttft_ms = int(statistics.median(ttfts)) if ttfts else 0
            ttft_std = statistics.stdev(ttfts) if len(ttfts) > 1 else 0.0
            prefill_tps = statistics.median(prefills) if prefills else 0.0
            vram_peak = max(s["vram_peak"] for s in samples)
            ram_peak = max(s["ram_peak"] for s in samples)
            token_count = samples[0]["token_count"]
            output = samples[0]["output"]  # calidad se evalúa sobre una sola respuesta
            n_samples = len(samples)
            error = ""
        else:
            # Ninguna muestra válida: propagar el error/cancelación con métricas a cero.
            tps = tps_std = ttft_std = prefill_tps = vram_peak = ram_peak = 0.0
            ttft_ms = token_count = 0
            n_samples = 0
            output = (last or {}).get("output", "")
            error = (last or {}).get("error", "")
            if self.cancelled.is_set() and not error:
                error = "cancelled"

        # Surfacing honesto: si el modelo no generó NADA y no hubo error/cancelación, suele
        # ser una KV demasiado agresiva (q4_0) que rompe la generación. No es un 0 silencioso.
        if not output.strip() and not error and not self.cancelled.is_set():
            if (last or {}).get("reasoned"):
                error = "the model spent all its tokens thinking, with no answer"
            else:
                error = "the model produced no tokens (KV cache too compressed for this model?)"
            await self.emit({"type": "log", "level": "warn", "text": f"{prompt.id}: {error}"})

        fallos: list[str] = []
        if prompt.code_tests and code_exec_enabled():
            # Ejecuta el código del modelo contra casos reales (en sandbox): mide si FUNCIONA.
            quality = await _quality_code(output, prompt.code_tests)
            method = "code-exec"
        elif prompt.checks:
            # Comprobaciones ponderadas: orden, asignación numérica, formato y señuelos.
            # En un hilo: con una respuesta larga, las expresiones regulares no son instantáneas.
            quality = await asyncio.to_thread(_quality_checks, output, prompt.checks)
            method = "checks"
            fallos = await asyncio.to_thread(_failed_checks, output, prompt.checks)
        elif prompt.keywords:
            # Checklist de atributos (p.ej. ground-truth de una imagen): mide corrección
            # de verdad, no solo solapamiento de tokens con una frase de referencia.
            quality = _quality_keywords(output, prompt.keywords)
            method = "checklist"
        else:
            quality = _quality_heuristic(output, prompt.reference)
            method = "heuristic"
        # Cortada no es lo mismo que equivocada: que se sepa.
        if samples and samples[0].get("cut"):
            fallos.insert(0, f"answer cut at {token_count} tokens")
            await self.emit(
                {
                    "type": "log",
                    "level": "warn",
                    "text": f"{prompt.id}: answer cut at the {token_count}-token limit",
                }
            )
        judge_mode = (self.req.judge or {}).get("mode", "heuristic")
        verifiable = bool(prompt.keywords or prompt.code_tests or prompt.checks)
        # El LLM-judge solo aplica a prompts SIN scorer verificable (no a checklist/código).
        if not verifiable and judge_mode in ("self", "api") and output.strip() and not error:
            j_url, j_model, j_headers = self._resolve_judge(headers, model_for_engine)
            if j_url and j_model:
                await self.emit({"type": "phase", "phase": "judging"})
                j_engine = self.req.judge.get("engine") if judge_mode == "api" else self.req.engine
                score = await _llm_judge_score(
                    prompt, output, j_url, j_model, j_headers, j_engine or ""
                )
                if score is not None:
                    quality = score
                    method = f"llm:{judge_mode}"
                else:
                    await self.emit(
                        {
                            "type": "log",
                            "level": "warn",
                            "text": f"{prompt.id}: LLM-judge did not respond, falling back to heuristic",
                        }
                    )

        # `failed` explica POR QUÉ la nota no es 100 (qué comprobación falló), en vez de
        # dejar un número desnudo que no se puede auditar.
        evt_q: dict[str, Any] = {
            "type": "phase",
            "phase": "quality",
            "score": quality,
            "method": method,
        }
        if fallos:
            evt_q["failed"] = fallos
        await self.emit(evt_q)

        result = ResultPayload(
            model_id=self.req.model,
            prompt_id=prompt.id,
            tps=round(tps, 2),
            ttft_ms=ttft_ms or 0,
            vram_gb=round(vram_peak, 2),
            ram_gb=round(ram_peak, 2),
            quality=quality,
            cost=0.0,
            ctx_used=token_count,
            raw_output=output[:OUTPUT_LIMIT],
            error=error,
            prefill_tps=round(prefill_tps, 2),
            tps_std=round(tps_std, 2),
            ttft_std=round(ttft_std, 2),
            n_samples=n_samples,
            prompt_version=prompt.version,
            scorer=method,
        )
        self.results.append(result)
        await self.emit({"type": "result", "result": result.model_dump()})

    def _resolve_judge(
        self, engine_headers: dict[str, str], model_for_engine: str
    ) -> tuple[str | None, str | None, dict[str, str]]:
        """Devuelve (base_url, model, headers) del juez según req.judge."""
        j = self.req.judge or {}
        mode = j.get("mode", "heuristic")
        if mode == "self":
            # El propio motor local se autoevalúa (offline, sin coste).
            return self.base_url, model_for_engine, engine_headers
        if mode == "api":
            j_engine = j.get("engine")
            base_url = j.get("base_url") or DEFAULT_BASE_URLS.get(j_engine or "")
            # Mismo allowlist anti-SSRF que el base_url principal: el juez también lleva la
            # API key del keyring en Authorization, así que su URL NO puede apuntar a
            # metadatos cloud (169.254.169.254) ni a la red interna.
            _validate_base_url(base_url)
            model = j.get("model")
            headers = {"Content-Type": "application/json"}
            # key del request o, si falta, la guardada en el keyring para ese proveedor
            key = j.get("api_key") or (secrets.get_key(j_engine) if j_engine else None)
            if key:
                headers["Authorization"] = f"Bearer {key}"
            return base_url, model, headers
        return None, None, engine_headers

    async def _record_error(self, prompt: Prompt, err: str) -> None:
        """Registra un resultado de error para `prompt` y lo emite como evento `result`
        (igual que el camino normal de `_run_one`) para que el panel en vivo lo muestre,
        no solo el log — si no, este prompt desaparecía de la UI en vivo aunque sí quedara
        persistido en la DB al terminar la run."""
        result = ResultPayload(
            model_id=self.req.model,
            prompt_id=prompt.id,
            tps=0.0,
            ttft_ms=0,
            vram_gb=0.0,
            ram_gb=0.0,
            quality=0.0,
            cost=0.0,
            ctx_used=0,
            raw_output="",
            error=err,
            # También en el camino de error: una fila sin versión de prompt no se puede
            # comparar luego con nada, ni siquiera para saber qué se intentó medir.
            prompt_version=prompt.version,
            n_samples=0,
        )
        self.results.append(result)
        await self.emit({"type": "result", "result": result.model_dump()})
