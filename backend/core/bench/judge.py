"""Juez LLM: otro modelo puntúa de 0 a 100 las respuestas que no tienen scorer verificable."""

from __future__ import annotations

import re

import httpx
from loguru import logger

from .clients import API_ENGINES, API_THINKING_TOKENS, FIXED_SAMPLING, _adapta_a_openai
from .prompts import NO_THINKING, Prompt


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
