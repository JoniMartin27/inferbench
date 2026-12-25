"""Clientes de streaming y juez LLM contra un servidor simulado (`httpx.MockTransport`)."""

import asyncio
import json
import time

import httpx
import pytest

from core.bench.clients import (
    _adapta_a_openai,
    _agotar,
    _stream_anthropic_chat,
    _stream_openai_chat,
)
from core.bench.judge import _build_judge_user, _llm_judge_score
from core.bench.prompts import Prompt

LOCAL = "http://127.0.0.1:8080"
PROMPT = Prompt(id="x", name="x", type="chat", prompt="hola", target_tokens=32)


def _sse(*eventos) -> str:
    return "".join(f"data: {e if isinstance(e, str) else json.dumps(e)}\n\n" for e in eventos)


def _trozo(texto=None, fin=None, **delta) -> dict:
    if texto is not None:
        delta["content"] = texto
    return {"choices": [{"delta": delta, "finish_reason": fin}]}


def _texto(texto) -> dict:
    return {"type": "content_block_delta", "delta": {"type": "text_delta", "text": texto}}


def _para(motivo) -> dict:
    return {"type": "message_delta", "delta": {"stop_reason": motivo}}


async def _recoge(cliente, cuerpo, *, status=200, base=LOCAL, sampling=None, extra=None):
    """Eventos que emite el cliente y peticiones que hizo."""
    peticiones: list[httpx.Request] = []

    def servidor(r: httpx.Request) -> httpx.Response:
        peticiones.append(r)
        return httpx.Response(status, content=cuerpo)

    async with httpx.AsyncClient(transport=httpx.MockTransport(servidor)) as c:
        args = [base, "modelo", PROMPT, sampling or {}, {"x-prueba": "1"}, c]
        if extra is not None:
            args.append(extra)
        return [e async for e in cliente(*args)], peticiones


# --- API OpenAI-compatible -------------------------------------------------------------


async def test_openai_separa_el_primer_token_y_pasa_los_timings():
    tiempos = {"predicted_per_second": 50.0, "prompt_per_second": 900.0}
    cuerpo = _sse(
        _trozo(role="assistant"),
        _trozo("ho"),
        _trozo("la"),
        {**_trozo(fin="stop"), "timings": tiempos},
        "[DONE]",
        _trozo("después del final"),
    )
    eventos, _ = await _recoge(_stream_openai_chat, cuerpo)
    assert eventos == [
        ("first_token", "ho"),
        ("token", "la"),
        ("timings", tiempos),
        ("done", None),
    ]


async def test_openai_url_cabeceras_y_cuerpo():
    _, [r] = await _recoge(
        _stream_openai_chat,
        _sse("[DONE]"),
        base=LOCAL + "/",
        sampling={"max_tokens": 7, "temperature": 0.2},
        extra={"cache_prompt": False, "model": "no debe pisar al de verdad"},
    )
    assert r.method == "POST" and str(r.url) == f"{LOCAL}/v1/chat/completions"
    assert r.headers["x-prueba"] == "1"
    cuerpo = json.loads(r.content)
    assert cuerpo["model"] == "modelo" and cuerpo["stream"] is True
    assert cuerpo["max_tokens"] == 7 and cuerpo["temperature"] == 0.2
    assert cuerpo["cache_prompt"] is False


@pytest.mark.parametrize("campo", ["reasoning_content", "reasoning"])
async def test_openai_razonar_no_cuenta_como_primer_token(campo):
    cuerpo = _sse(_trozo(**{campo: "mmm"}), _trozo("ya"), "[DONE]")
    eventos, _ = await _recoge(_stream_openai_chat, cuerpo)
    assert eventos == [("reasoning", None), ("first_token", "ya"), ("done", None)]


async def test_openai_quedarse_sin_tokens_antes_o_despues_de_escribir():
    mudo, _ = await _recoge(_stream_openai_chat, _sse(_trozo(fin="length"), "[DONE]"))
    assert mudo == [("reasoning", None), ("done", None)]
    cortado, _ = await _recoge(
        _stream_openai_chat, _sse(_trozo("ho"), _trozo(fin="length"), "[DONE]")
    )
    assert cortado == [("first_token", "ho"), ("cut", None), ("done", None)]


async def test_openai_ignora_lo_que_no_es_un_trozo():
    cuerpo = ": latido\n\n" + _sse("{roto", {"choices": []}, _trozo("ok"))
    eventos, _ = await _recoge(_stream_openai_chat, cuerpo)  # y sin [DONE] también acaba
    assert eventos == [("first_token", "ok"), ("done", None)]


@pytest.mark.parametrize("cliente", [_stream_openai_chat, _stream_anthropic_chat])
async def test_un_error_http_llega_con_su_codigo_y_texto_recortado(cliente):
    with pytest.raises(RuntimeError) as e:
        await _recoge(cliente, b"sin memoria \xff" + b"x" * 1000, status=503)
    mensaje = str(e.value)
    assert mensaje.startswith("HTTP 503: sin memoria \ufffd")
    assert len(mensaje) == len("HTTP 503: ") + 500


# --- API nativa de Anthropic -----------------------------------------------------------


async def test_anthropic_separa_el_primer_token_y_acaba_en_message_stop():
    cuerpo = "event: message_start\n" + _sse(
        {"type": "message_start"},
        "{roto",
        "",
        _texto(""),
        _texto("ho"),
        _texto("la"),
        _para("end_turn"),
        {"type": "message_stop"},
        _texto("después del final"),
    )
    eventos, [r] = await _recoge(_stream_anthropic_chat, cuerpo, base=LOCAL + "/")
    assert eventos == [("first_token", "ho"), ("token", "la"), ("done", None)]
    assert str(r.url) == f"{LOCAL}/v1/messages" and r.headers["x-prueba"] == "1"
    assert json.loads(r.content)["max_tokens"] == 32


async def test_anthropic_quedarse_sin_tokens_antes_o_despues_de_escribir():
    mudo, _ = await _recoge(_stream_anthropic_chat, _sse(_para("max_tokens")))
    assert mudo == [("reasoning", None), ("done", None)]
    cortado, _ = await _recoge(_stream_anthropic_chat, _sse(_texto("ho"), _para("max_tokens")))
    assert cortado == [("first_token", "ho"), ("cut", None), ("done", None)]


@pytest.mark.parametrize(
    ("evento", "mensaje"),
    [
        (_para("refusal"), "declined to answer"),
        ({"type": "error", "error": {"message": "Overloaded"}}, "stream error: Overloaded"),
        ({"type": "error"}, "stream error: unknown error"),
    ],
)
async def test_anthropic_un_fallo_a_mitad_no_se_traga(evento, mensaje):
    with pytest.raises(RuntimeError, match=mensaje):
        await _recoge(_stream_anthropic_chat, _sse(_texto("ho"), evento))


# --- Piezas comunes --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("base", "clave"),
    [
        ("https://api.openai.com", "max_completion_tokens"),
        ("https://openrouter.ai/api", "max_tokens"),
        (LOCAL, "max_tokens"),
    ],
)
def test_solo_openai_recibe_max_completion_tokens(base, clave):
    assert _adapta_a_openai(base, {"max_tokens": 5}) == {clave: 5}


async def test_agotar_no_espera_a_un_servidor_que_no_cierra():
    async def colgado():
        yield "una"
        await asyncio.sleep(30)

    t0 = time.perf_counter()
    await _agotar(colgado())
    assert time.perf_counter() - t0 < 5


async def test_agotar_traga_un_corte_de_red():
    async def cortado():
        yield "una"
        raise httpx.ReadError("corte")

    await _agotar(cortado())


# --- Juez LLM --------------------------------------------------------------------------


def _juez(monkeypatch, responde) -> list[httpx.Request]:
    peticiones: list[httpx.Request] = []
    real = httpx.AsyncClient

    def servidor(r: httpx.Request) -> httpx.Response:
        peticiones.append(r)
        return responde(r)

    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(servidor), **kw)
    )
    return peticiones


async def test_el_juez_no_gasta_una_llamada_en_una_respuesta_vacia(monkeypatch):
    peticiones = _juez(monkeypatch, lambda r: httpx.Response(500))
    assert await _llm_judge_score(PROMPT, "  \n", LOCAL, "m", {}) == 0.0
    assert peticiones == []


async def test_el_juez_manda_la_rubrica_y_lee_la_nota(monkeypatch):
    peticiones = _juez(
        monkeypatch,
        lambda r: httpx.Response(200, json={"choices": [{"message": {"content": "Score: 73"}}]}),
    )
    assert await _llm_judge_score(PROMPT, "adiós", LOCAL + "/", "m", {"x-prueba": "1"}) == 73.0
    [r] = peticiones
    assert str(r.url) == f"{LOCAL}/v1/chat/completions" and r.headers["x-prueba"] == "1"
    cuerpo = json.loads(r.content)
    assert cuerpo["stream"] is False
    assert cuerpo["messages"] == [{"role": "user", "content": _build_judge_user(PROMPT, "adiós")}]


def _sin_red(r: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("sin red", request=r)


@pytest.mark.parametrize(
    "responde",
    [
        _sin_red,
        lambda r: httpx.Response(500),
        lambda r: httpx.Response(200, text="no es json"),
        lambda r: httpx.Response(200, json={"choices": []}),
        lambda r: httpx.Response(200, json={"choices": [{"message": {"content": None}}]}),
        lambda r: httpx.Response(200, json={"choices": [{"message": {"content": "bien"}}]}),
    ],
)
async def test_si_el_juez_falla_no_hay_nota_inventada(monkeypatch, responde):
    _juez(monkeypatch, responde)
    assert await _llm_judge_score(PROMPT, "algo", LOCAL, "m", {}) is None


def test_la_rubrica_lleva_referencia_solo_si_la_hay_y_recorta_la_respuesta():
    assert "REFERENCE" not in _build_judge_user(PROMPT, "a")
    con = PROMPT.model_copy(update={"reference": " guía "})
    texto = _build_judge_user(con, "z" * 7000)
    assert "REFERENCE (a guide, not literal): guía\n" in texto
    assert "z" * 6000 in texto and "z" * 6001 not in texto
