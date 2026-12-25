"""Lo que cambió con los modelos de 2026: KV parcial, razonamiento por defecto y APIs estrictas."""

from __future__ import annotations

import json
import re

import httpx
import pytest

from core import benchmark as bm
from core import serve
from core.benchmark import API_THINKING_TOKENS, BenchmarkRequest, BenchmarkRunner, Prompt
from core.compat import kv_per_token_mb_f16
from core.gguf_reader import kv_bytes_per_token
from core.models_catalog import load_models
from scripts.enrich_dates import publicado

# --- KV-cache: solo cuentan las capas que la guardan -------------------------------------


def _meta(**campos) -> dict:
    base = {
        "block_count": 8,
        "embedding_length": 1024,
        "attention.head_count": 16,
        "attention.head_count_kv": 4,
    }
    meta = {f"x.{k.replace('__', '.')}": v for k, v in {**base, **campos}.items()}
    return {"general.architecture": "x", **meta}


CAPA = 2 * 4 * (64 + 64)  # f16 · cabezas KV · (K + V)


@pytest.mark.parametrize(
    ("campos", "capas"),
    [
        ({}, 8),
        ({"full_attention_interval": 4}, 2),
        ({"full_attention_interval": 4, "block_count": 9, "nextn_predict_layers": 1}, 2),
        ({"attention__head_count_kv": [0, 4, 0, 4, 0, 4, 0, 8]}, 5),
        ({"attention__recurrent_layers": [True] * 6 + [False] * 2}, 2),
        ({"attention__shared_kv_layers": 3}, 5),
        ({"num_loops": 2}, 16),
        ({"loop__start": 2, "loop__end": 4, "loop__count": 3}, 12),
        # Ventana de 128 con 4 slots y un ubatch de 512: 1024 celdas de 4096, un cuarto de capa.
        (
            {
                "attention__sliding_window": 128,
                "attention__sliding_window_pattern": [True] * 4 + [False] * 4,
            },
            5,
        ),
        ({"attention__sliding_window": 128, "attention__sliding_window_pattern": 4}, 3.5),
        # Una ventana sin decir qué capas la usan no descuenta nada.
        ({"attention__sliding_window": 128}, 8),
        # Y una más grande que el contexto de referencia, tampoco.
        ({"attention__sliding_window": 4096, "attention__sliding_window_pattern": [True] * 8}, 8),
    ],
)
def test_kv_cuenta_solo_las_capas_que_la_guardan(campos, capas):
    assert kv_bytes_per_token(_meta(**campos)) == capas * CAPA


@pytest.mark.parametrize("falta", ["block_count", "attention.head_count", "embedding_length"])
def test_kv_sin_datos_es_none(falta):
    meta = _meta()
    del meta[f"x.{falta}"]
    assert kv_bytes_per_token(meta) is None


def test_compat_prefiere_la_kv_de_la_cabecera():
    qwen = next(m for m in load_models() if m.id == "qwen3.5-0.8b")
    # MEDIDO: llama-server reserva 384 MiB para 32768 tokens.
    assert kv_per_token_mb_f16(qwen) * 32768 == 384
    assert kv_per_token_mb_f16(qwen.model_copy(update={"kv_bytes": None})) * 32768 > 3 * 384


# --- Catálogo ----------------------------------------------------------------------------


def test_catalogo_coherente():
    modelos = load_models()
    assert len({m.id for m in modelos}) == len(modelos)
    for m in modelos:
        assert 0 < m.active_b <= m.params_b, m.id
        assert m.license, m.id
        assert re.fullmatch(r"20\d\d-(0[1-9]|1[0-2])", m.released or ""), m.id
        if m.hf_gguf and "image" not in m.tags:
            assert "{quant}" in m.hf_gguf.file_template, m.id
        if m.min_llamacpp is not None:
            # Verificados contra la cabecera del fichero: no les puede faltar la KV.
            assert m.kv_bytes and 3000 < m.min_llamacpp < 100_000, m.id


# --- El motor real, con el servidor falso --------------------------------------------------


def _sse(*trozos: dict) -> bytes:
    return b"".join(b"data: " + json.dumps(t).encode() + b"\n\n" for t in trozos)


def _openai(finish: str | None = None, **delta) -> dict:
    return {"choices": [{"delta": delta, "finish_reason": finish}]}


async def _medir(monkeypatch, engine: str, respuesta: bytes, **req):
    """Mide un prompt de 32 tokens. Devuelve (cuerpo enviado, resultado)."""
    enviados: list[dict] = []

    def servidor(r: httpx.Request) -> httpx.Response:
        enviados.append(json.loads(r.content))
        return httpx.Response(200, content=respuesta)

    monkeypatch.setattr(bm, "MEASURE_ITERS", 1)
    monkeypatch.setattr(bm, "WARMUP_ENABLED", False)
    runner = BenchmarkRunner(BenchmarkRequest(engine=engine, model="m", **req))
    async with httpx.AsyncClient(transport=httpx.MockTransport(servidor)) as c:
        runner._client = c
        await runner._run_one(
            Prompt(id="x", name="x", type="chat", prompt="hola", target_tokens=32), {}
        )
    return enviados[0], runner.results[0]


@pytest.mark.parametrize("engine", ["llamacpp", "vllm", "sglang"])
async def test_a_los_motores_locales_se_les_pide_no_razonar(monkeypatch, engine):
    cuerpo, r = await _medir(
        monkeypatch, engine, _sse(_openai(content="ho"), _openai(content="la"))
    )
    assert cuerpo["chat_template_kwargs"] == {"enable_thinking": False}
    assert (cuerpo["max_tokens"], cuerpo["temperature"]) == (32, 0.7)
    assert (r.raw_output, r.error) == ("hola", "")


@pytest.mark.parametrize("engine", ["llamacpp", "vllm", "openai"])
async def test_llamacpp_mide_el_prompt_entero_y_no_su_cache(monkeypatch, engine):
    """`cache_prompt` es de llama.cpp: OpenAI rechaza con 400 lo que no conoce."""
    cuerpo, _ = await _medir(monkeypatch, engine, _sse(_openai(content="hola")), api_key="k")
    assert cuerpo.get("cache_prompt") is (False if engine == "llamacpp" else None)


async def test_ollama_tiene_su_propio_interruptor(monkeypatch):
    cuerpo, _ = await _medir(monkeypatch, "ollama", _sse(_openai(content="hola")))
    assert cuerpo["reasoning_effort"] == "none" and "chat_template_kwargs" not in cuerpo


@pytest.mark.parametrize("campo", ["reasoning_content", "reasoning"])
async def test_agotar_los_tokens_razonando_no_es_un_cero_mudo(monkeypatch, campo):
    _, r = await _medir(monkeypatch, "llamacpp", _sse(_openai(**{campo: "a ver…"})))
    assert "tokens thinking" in r.error


async def test_no_escribir_nada_sin_razonar_sigue_siendo_otro_error(monkeypatch):
    _, r = await _medir(monkeypatch, "llamacpp", _sse(_openai("stop")))
    assert "produced no tokens" in r.error


async def test_openai_usa_su_tope_y_no_recibe_nuestro_muestreo(monkeypatch):
    cuerpo, r = await _medir(monkeypatch, "openai", _sse(_openai("length")))
    assert cuerpo["max_completion_tokens"] == 32 + API_THINKING_TOKENS
    assert not {"max_tokens", "temperature", "top_p", "chat_template_kwargs"} & set(cuerpo)
    assert "tokens thinking" in r.error  # OpenAI no enseña el razonamiento


@pytest.mark.parametrize("engine", ["openrouter", "nvidia"])
async def test_las_demas_apis_conservan_max_tokens_y_muestreo(monkeypatch, engine):
    cuerpo, _ = await _medir(monkeypatch, engine, _sse(_openai(content="hola")))
    assert cuerpo["max_tokens"] == 32 + API_THINKING_TOKENS and cuerpo["temperature"] == 0.7
    assert "max_completion_tokens" not in cuerpo


async def test_anthropic_sin_muestreo_y_con_sitio_para_razonar(monkeypatch):
    texto = {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "hola"}}
    cuerpo, r = await _medir(monkeypatch, "anthropic", _sse(texto, {"type": "message_stop"}))
    assert cuerpo["max_tokens"] == 32 + API_THINKING_TOKENS
    assert not {"temperature", "top_p", "top_k"} & set(cuerpo)
    assert (r.raw_output, r.error) == ("hola", "")


@pytest.mark.parametrize(
    ("motivo", "error"), [("max_tokens", "tokens thinking"), ("refusal", "declined to answer")]
)
async def test_anthropic_dice_por_que_no_hay_respuesta(monkeypatch, motivo, error):
    fin = {"type": "message_delta", "delta": {"stop_reason": motivo}}
    _, r = await _medir(monkeypatch, "anthropic", _sse(fin, {"type": "message_stop"}))
    assert error in r.error


def test_el_muestreo_que_cambia_el_usuario_si_se_manda_y_se_guarda():
    req = BenchmarkRequest(
        engine="anthropic", model="m", sampling={"temperature": 0.2, "top_p": 0.95}
    )
    assert json.loads(req.model_dump_json())["sampling"] == {"temperature": 0.2}
    assert BenchmarkRequest(engine="openai", model="m").sampling == {}
    assert BenchmarkRequest(engine="llamacpp", model="m").sampling == bm.DEFAULT_SAMPLING


@pytest.mark.parametrize(
    ("engine", "url", "esperado"),
    [
        (
            "openai",
            "https://api.openai.com",
            {"max_completion_tokens": 16 + API_THINKING_TOKENS},
        ),
        (
            "llamacpp",
            "http://127.0.0.1:8080",
            {
                "max_tokens": 16,
                "temperature": 0.0,
                "chat_template_kwargs": {"enable_thinking": False},
            },
        ),
    ],
)
async def test_el_juez_tambien_se_adapta(monkeypatch, engine, url, esperado):
    enviados: list[dict] = []

    def servidor(r: httpx.Request) -> httpx.Response:
        enviados.append(json.loads(r.content))
        return httpx.Response(200, json={"choices": [{"message": {"content": "80"}}]})

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(servidor))
    )
    p = Prompt(id="x", name="x", type="chat", prompt="hola")
    assert await bm._llm_judge_score(p, "respuesta", url, "m", {}, engine) == 80
    cuerpo = enviados[0]
    assert {k: v for k, v in cuerpo.items() if k not in ("model", "messages", "stream")} == esperado


@pytest.mark.parametrize(
    ("original", "gguf", "fecha"),
    [
        ("2025-10", "2025-12", "2025-12"),  # creado en privado y publicado con su GGUF
        ("2025-12", "2026-01", "2026-01"),
        ("2024-07", "2024-07", "2024-07"),
        ("2025-01", "2025-05", "2025-01"),  # GGUF hecho mucho después
        ("2025-05", "2025-04", "2025-05"),
        (None, "2025-05", "2025-05"),
        ("2025-05", None, "2025-05"),
        (None, None, None),
    ],
)
def test_fecha_de_publicacion(original, gguf, fecha):
    assert publicado(original, gguf) == fecha


async def _conversar(monkeypatch, mensaje: dict) -> tuple[dict, dict]:
    enviados: list[dict] = []

    def servidor(r: httpx.Request) -> httpx.Response:
        enviados.append(json.loads(r.content))
        return httpx.Response(200, json={"choices": [{"message": mensaje}]})

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(servidor))
    )
    mgr = serve.ServeManager()
    mgr.phase, mgr.engine, mgr.model_id = "ready", "llamacpp", "m"
    monkeypatch.setattr(mgr, "_engine_running", lambda: True)
    monkeypatch.setattr(serve.ServeManager, "endpoint", "http://127.0.0.1:8080/v1")
    r = await mgr.chat([{"role": "user", "content": "hola"}])
    return enviados[0], r


async def test_conversar_pide_respuesta_directa(monkeypatch):
    cuerpo, r = await _conversar(monkeypatch, {"content": "hola"})
    assert cuerpo["chat_template_kwargs"] == {"enable_thinking": False}
    assert r["content"] == "hola"


async def test_conversar_explica_una_respuesta_gastada_en_razonar(monkeypatch):
    with pytest.raises(serve.ServeError, match="tokens thinking"):
        await _conversar(monkeypatch, {"content": "", "reasoning_content": "a ver…"})


def test_los_tamanos_publicados_cuadran_con_los_parametros():
    """Un repositorio con dos juegos de la misma versión llegó a contar el doble."""
    for m in load_models():
        if not (m.hf_gguf and m.hf_gguf.sizes):
            continue
        assert m.hf_gguf.sizes.keys() == m.hf_gguf.files.keys(), m.id
        for quant, gb in m.hf_gguf.sizes.items():
            bits = gb * 1024**3 * 8 / (m.params_b * 1e9)
            assert 0.5 < bits < 17.5, (m.id, quant, round(bits, 1))
        assert m.size_base_gb / m.params_b < 2.5, m.id
