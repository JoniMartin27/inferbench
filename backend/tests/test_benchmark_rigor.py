"""Tests del rigor de benchmark: migración de DB, métricas nuevas del resultado y la
derivación de cuantizaciones disponibles (para el mensaje de error enriquecido)."""

from __future__ import annotations

import asyncio
import sqlite3

import pytest

from core.benchmark import BenchmarkRequest, BenchmarkRunner, ResultPayload, get_prompt
from core.model_manager import _quants_from_filenames


def test_result_payload_has_rigor_fields_with_defaults():
    r = ResultPayload(
        model_id="m",
        prompt_id="chat",
        tps=100.0,
        ttft_ms=200,
        vram_gb=3.0,
        ram_gb=8.0,
        quality=90.0,
        cost=0.0,
        ctx_used=128,
        raw_output="hola",
    )
    # Defaults razonables cuando no se especifican (compatibilidad hacia atrás).
    assert r.prefill_tps == 0.0
    assert r.tps_std == 0.0
    assert r.ttft_std == 0.0
    assert r.n_samples == 1
    # Y se pueden poblar con la agregación de varias muestras.
    r2 = ResultPayload(
        model_id="m",
        prompt_id="chat",
        tps=350.0,
        ttft_ms=290,
        vram_gb=3.3,
        ram_gb=16.0,
        quality=80.0,
        cost=0.0,
        ctx_used=128,
        raw_output="x",
        prefill_tps=340.0,
        tps_std=4.1,
        ttft_std=5.7,
        n_samples=3,
    )
    assert r2.n_samples == 3 and r2.prefill_tps == 340.0


def test_db_migration_is_idempotent_and_adds_columns(tmp_path, monkeypatch):
    import db as dbmod

    # Apunta la DB a un fichero temporal y recrea el engine sobre él.
    from sqlmodel import create_engine

    db_path = tmp_path / "t.sqlite"
    monkeypatch.setattr(dbmod, "DB_PATH", db_path)
    monkeypatch.setattr(
        dbmod,
        "_engine",
        create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False}),
    )

    # Simula una tabla "vieja" SIN las columnas nuevas, para probar el ALTER.
    con = sqlite3.connect(db_path)
    con.execute(
        "CREATE TABLE benchmark_results (id INTEGER PRIMARY KEY, run_id TEXT, "
        "model_id TEXT, prompt_id TEXT, tps FLOAT, ttft_ms INTEGER)"
    )
    con.commit()
    con.close()

    dbmod.init_db()  # primera migración: añade columnas
    dbmod.init_db()  # idempotente: no debe fallar al re-ejecutarse

    con = sqlite3.connect(db_path)
    cols = {row[1] for row in con.execute("PRAGMA table_info(benchmark_results)")}
    con.close()
    for col in ("prefill_tps", "tps_std", "ttft_std", "n_samples"):
        assert col in cols, f"falta la columna migrada {col}"


def test_quants_from_filenames_bartowski_dash():
    tmpl = "Qwen_Qwen3-4B-{quant}.gguf"
    files = [
        "Qwen_Qwen3-4B-Q4_K_M.gguf",
        "Qwen_Qwen3-4B-Q8_0.gguf",
        "Qwen_Qwen3-4B-IQ2_XS.gguf",
        "README.md",  # ruido: no casa
        "Qwen_Qwen3-4B-mmproj-f16.gguf",  # projector: no es un quant válido del patrón base
    ]
    quants = _quants_from_filenames(tmpl, files)
    # Ordenadas por calidad descendente.
    assert quants[0] == "Q8_0"
    assert "Q4_K_M" in quants
    assert "IQ2_XS" in quants
    # El mmproj no debe colarse como cuantización Q*/IQ*.
    assert "mmproj-f16" not in quants


def test_quants_from_filenames_thebloke_dot_lowercase():
    tmpl = "tinyllama-1.1b-chat-v1.0.{quant}.gguf"
    files = [
        "tinyllama-1.1b-chat-v1.0.Q4_K_M.gguf",
        "tinyllama-1.1b-chat-v1.0.Q2_K.gguf",
    ]
    quants = _quants_from_filenames(tmpl, files)
    assert quants == ["Q4_K_M", "Q2_K"]  # Q4_K_M ordena antes que Q2_K


def test_quants_from_filenames_subdir_prefix_ignored():
    # Algunos repos sirven el fichero bajo un subdir; solo importa el basename.
    tmpl = "model-{quant}.gguf"
    files = ["main/model-Q4_K_M.gguf", "model-Q6_K.gguf"]
    quants = _quants_from_filenames(tmpl, files)
    assert set(quants) == {"Q4_K_M", "Q6_K"}


def test_run_one_emits_result_event_when_base_url_missing():
    # Si el motor no tiene base_url resuelta, _run_one debe registrar Y EMITIR un evento
    # "result" (como el camino normal), no solo loguear el error — si no, el panel en vivo
    # se queda sin esa fila aunque sí termine persistida en la DB al acabar la run.
    req = BenchmarkRequest(engine="unknown-engine", model="m", prompts=["chat"], auto=False)
    runner = BenchmarkRunner(req)
    assert runner.base_url is None
    prompt = get_prompt("chat")
    assert prompt is not None

    asyncio.run(runner._run_one(prompt, {}))

    assert len(runner.results) == 1
    assert runner.results[0].error

    events = []
    while not runner.queue.empty():
        events.append(runner.queue.get_nowait())
    result_events = [e for e in events if e["type"] == "result"]
    assert len(result_events) == 1
    assert result_events[0]["result"]["error"] == runner.results[0].error


def test_error_rows_still_record_which_prompt_version_was_attempted():
    # Una fila de error sin versión de prompt no se puede comparar luego con nada, ni
    # siquiera para saber qué se intentó medir.
    req = BenchmarkRequest(engine="unknown-engine", model="m", prompts=["chat"], auto=False)
    runner = BenchmarkRunner(req)
    prompt = get_prompt("chat")
    assert prompt is not None

    asyncio.run(runner._run_one(prompt, {}))

    fila = runner.results[0]
    assert fila.error
    assert fila.prompt_version == prompt.version
    assert fila.scorer == ""  # no se puntuó nada: no se inventa un scorer
    assert fila.n_samples == 0


def _runner_con_respuesta(prompt_id: str, salida: str):
    """Runner con el motor sustituido por una respuesta fija: puntúa sin red ni GPU."""
    req = BenchmarkRequest(
        engine="llamacpp",
        model="m",
        prompts=[prompt_id],
        auto=False,
        base_url="http://localhost:8080",
    )
    runner = BenchmarkRunner(req)
    pasadas = runner.pasadas = []

    async def _fake_pass(prompt, headers, model_for_engine, measure=True, speed_only=False):
        pasadas.append(speed_only)
        return {
            "decode_tps": 100.0,
            "ttft_ms": 50,
            "prefill_tps": 200.0,
            "vram_peak": 1.0,
            "ram_peak": 2.0,
            "token_count": 10,
            "output": salida,
            "error": "",
        }

    runner._one_pass = _fake_pass
    return runner


def test_result_records_the_prompt_version_and_the_scorer_used():
    # Sin estos dos campos, comparar notas entre runs es inválido en cuanto la batería
    # cambia: MEDIDO sobre el historial real, filas del prompt `chat` guardaban respuestas
    # a dos preguntas distintas ("recomiéndame 3 libros" y "lista los ocho planetas") con
    # la misma etiqueta y sin forma de distinguirlas.
    prompt = get_prompt("chat")
    assert prompt is not None
    runner = _runner_con_respuesta(
        "chat", "Mercury, Venus, Earth, Mars, Jupiter, Saturn, Uranus, Neptune"
    )

    asyncio.run(runner._run_one(prompt, {}))

    fila = runner.results[0]
    assert not fila.error
    assert fila.quality == 100.0
    assert fila.prompt_version == prompt.version
    assert fila.scorer == "checks"


def test_quality_event_says_which_checks_failed():
    # La nota tiene que ser auditable: un número desnudo no se puede discutir.
    prompt = get_prompt("chat")
    assert prompt is not None
    # Los ocho planetas, pero desordenados y con Plutón de propina.
    runner = _runner_con_respuesta(
        "chat", "Venus, Mercury, Earth, Mars, Jupiter, Saturn, Neptune, Uranus and Pluto"
    )

    asyncio.run(runner._run_one(prompt, {}))

    eventos = []
    while not runner.queue.empty():
        eventos.append(runner.queue.get_nowait())
    calidad = [e for e in eventos if e.get("phase") == "quality"]
    assert len(calidad) == 1
    assert calidad[0]["method"] == "checks"
    assert set(calidad[0]["failed"]) == {"in order from the Sun", "no dwarf planets"}
    assert 0 < calidad[0]["score"] < 100


def test_solo_la_pasada_que_se_puntua_escribe_la_respuesta_entera():
    # Un problema con desarrollo son miles de tokens: repetirlos cuatro veces no mide nada nuevo.
    runner = _runner_con_respuesta("chat", "Mercury")
    asyncio.run(runner._run_one(get_prompt("chat"), {}))
    calentamiento, primera, *resto = runner.pasadas
    assert calentamiento and not primera and resto and all(resto)


def test_las_pasadas_de_velocidad_se_cortan_antes(monkeypatch):
    import core.benchmark as b

    vistos = []

    async def _stream(base_url, model, prompt, sampling, *a):
        vistos.append(sampling.get("max_tokens"))
        yield ("first_token", "hola")
        yield ("cut", None)
        yield ("done", None)

    monkeypatch.setattr(b, "_stream_openai_chat", _stream)
    runner = _runner_con_respuesta("chat", "")
    largo = get_prompt("logic-grid")
    uno = BenchmarkRunner._one_pass
    res = asyncio.run(uno(runner, largo, {}, "m", measure=True))
    assert res["cut"] is True
    asyncio.run(uno(runner, largo, {}, "m", measure=True, speed_only=True))
    corto = get_prompt("chat")
    asyncio.run(uno(runner, corto, {}, "m", measure=True, speed_only=True))
    assert vistos == [largo.target_tokens, b.SPEED_PASS_TOKENS, corto.target_tokens]


# Entrada real (sistema + enunciado), contada con `llama-tokenize`: el que más gasta de Qwen2.5,
# Llama 3.2, Phi-3.5, Gemma 2, Ministral 3, TinyLlama y SmolLM2.
TOKENS_REALES = {
    "code-debug": 354,
    "code-hard": 167,
    "error-finding": 504,
    "json-nested": 499,
    "logic-grid": 395,
    "math-multistep": 383,
    "policy-rules": 636,
    "scheduling": 415,
    "state-tracking": 459,
    "summary": 162,
    "table-analysis": 583,
    "tool-calling": 427,
    "long-context": 4969,
    "long-context-multihop": 6093,
    "long-context-updates": 6092,
}
PLANTILLA = 40  # lo que añade la plantilla de chat


@pytest.mark.parametrize("pid", TOKENS_REALES)
def test_el_tope_cabe_en_el_contexto_de_los_motores_que_rechazan(pid):
    # SGLang rechaza lo que no cabe: la pregunta se quedaba sin nota.
    from core.benchmark import _hueco

    p = get_prompt(pid)
    entrada = TOKENS_REALES[pid] + PLANTILLA
    ctx = 8192 if p.context_file else 4096  # los textos largos no caben en 4096
    tope = min(p.target_tokens, _hueco(p, ctx))
    assert entrada + tope <= ctx
    # Y sin pasarse de prudente: la respuesta tiene sitio.
    assert tope >= min(p.target_tokens, 1900)
    assert _hueco(p, None) > p.target_tokens
    assert _hueco(p, str(ctx)) == _hueco(p, ctx)


@pytest.mark.parametrize(
    ("motor", "recorta"),
    [("vllm", True), ("sglang", True), ("tgi", True), ("llamacpp", False), ("ollama", False)],
)
def test_solo_se_recorta_a_los_motores_que_rechazan(monkeypatch, motor, recorta):
    import core.benchmark as b

    vistos = []

    async def _stream(base_url, model, prompt, sampling, *a):
        vistos.append(sampling["max_tokens"])
        yield ("first_token", "hola")
        yield ("done", None)

    monkeypatch.setattr(b, "_stream_openai_chat", _stream)
    runner = _runner_con_respuesta("chat", "")
    runner.req.engine = motor
    runner.resolved_opts = {"contextLen": 4096}
    p = get_prompt("logic-grid")
    asyncio.run(BenchmarkRunner._one_pass(runner, p, {}, "m", measure=True))
    assert (vistos[0] < p.target_tokens) is recorta


def test_una_respuesta_cortada_lo_dice():
    runner = _runner_con_respuesta("chat", "Mercury, Venus")
    entera = runner._one_pass

    async def _cortada(*a, **kw):
        return {**await entera(*a, **kw), "cut": True}

    runner._one_pass = _cortada
    asyncio.run(runner._run_one(get_prompt("chat"), {}))
    eventos = []
    while not runner.queue.empty():
        eventos.append(runner.queue.get_nowait())
    calidad = next(e for e in eventos if e.get("phase") == "quality")
    assert calidad["failed"][0] == "answer cut at 10 tokens"


def test_una_respuesta_degenerada_no_tumba_la_medicion():
    for pid, salida in (
        ("tool-calling", "[" * 1500),
        ("tool-calling", "[" * 900 + "]" * 900),
        ("json-nested", '{"order_id": "PO-7731", "total": ' + "9" * 400 + "}"),
        ("json-nested", '{"order_id": "PO-7731", "total": NaN, "express": 1e999}'),
    ):
        runner = _runner_con_respuesta(pid, salida)
        asyncio.run(runner._run_one(get_prompt(pid), {}))
        assert not runner.results[0].error
        assert runner.results[0].quality < 50
