"""Clientes de streaming: la API OpenAI-compatible y la nativa de Anthropic.

Los dos emiten los mismos eventos `(tipo, dato)`: first_token, token, reasoning, cut, timings, done.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any, AsyncIterator
from urllib.parse import urlparse

import httpx

from .prompts import Prompt, _build_chat_body, _image_b64, _prompt_user_text

API_ENGINES = {"openai", "anthropic", "openrouter", "nvidia"}

# En las APIs no hay un modo común de apagarlo (los Claude y GPT actuales contestan 400), y lo
# que razonan cuenta dentro del tope de tokens: se les deja sitio aparte de la respuesta.
API_THINKING_TOKENS = 2048

# Sus modelos actuales solo admiten el muestreo de fábrica: con el nuestro contestan 400.
FIXED_SAMPLING = {"openai", "anthropic"}


def _adapta_a_openai(base_url: str, body: dict[str, Any]) -> dict[str, Any]:
    """OpenAI rechaza `max_tokens` en los modelos que razonan; el resto no conoce el nuevo."""
    if urlparse(base_url).hostname == "api.openai.com":
        body["max_completion_tokens"] = body.pop("max_tokens")
    return body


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
