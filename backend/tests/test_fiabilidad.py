"""Fiabilidad del benchmark: que una ejecución siempre termine, diga cómo terminó, mida la
configuración que se le pidió y se pueda parar.

Ningún test arranca un motor ni carga un modelo: el proceso del motor se sustituye por un
doble y las respuestas HTTP por un servidor local de juguete.
"""

from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

import api.benchmark as bench_api
import core.benchmark as bm
import db
from core import compat, native_runtime, optimizer, serve
from core.bench import code_exec
from core.benchmark import BenchmarkRequest, BenchmarkRunner, _quality_code
from core.hardware import GPUInfo, detect_hardware
from core.models_catalog import load_models
from main import app

client = TestClient(app)


@pytest.fixture(autouse=True)
def _limpio():
    db.init_db()
    yield
    bench_api._ACTIVE.clear()
    bench_api._RUNNERS.clear()
    native_runtime._LOADED.clear()
    with db._engine.begin() as conn:
        conn.execute(text("DELETE FROM benchmark_results WHERE run_id LIKE 'fiab-%'"))
        conn.execute(text("DELETE FROM benchmark_runs WHERE id LIKE 'fiab-%'"))


def _runner(**kw) -> BenchmarkRunner:
    base = {"engine": "openai", "model": "gpt-x", "prompts": ["chat"], "api_key": "k"}
    r = BenchmarkRunner(BenchmarkRequest(**{**base, **kw}))
    r.run_id = f"fiab-{r.run_id}"
    return r


def _fila(run_id: str, status: str = "running", opts: str = "{}") -> None:
    with db.get_session() as s:
        s.add(
            db.BenchmarkRun(
                id=run_id, ts=1, engine="openai", hw_json="{}", opts_json=opts, status=status
            )
        )
        s.commit()


def _estado(run_id: str):
    with db.get_session() as s:
        return s.get(db.BenchmarkRun, run_id)


def _resultado(error: str = "") -> bm.ResultPayload:
    return bm.ResultPayload(
        model_id="m",
        prompt_id="chat",
        tps=0 if error else 10,
        ttft_ms=1,
        vram_gb=0,
        ram_gb=0,
        quality=0,
        cost=0,
        ctx_used=1,
        raw_output="",
        error=error,
    )


# --- Una ejecución siempre termina ------------------------------------------------------


def test_la_ejecucion_termina_aunque_nadie_lea_el_stream():
    """Con la cola llena y sin consumidor, el evento final no puede quedarse esperando:
    dejaría tomado el lock del motor y ninguna ejecución posterior arrancaría."""

    async def prueba():
        r = _runner()

        async def _run_one(_p, _h):
            for i in range(r.queue.maxsize + 50):
                await r.emit({"type": "tokens", "current": i})
            r.results.append(_resultado())

        r._run_one = _run_one
        await asyncio.wait_for(r.run(), timeout=5)
        eventos = []
        while not r.queue.empty():
            eventos.append(r.queue.get_nowait()["type"])
        return eventos

    eventos = asyncio.run(prueba())
    assert eventos[-2:] == ["done", "_eof"]


def test_una_ejecucion_cancelada_en_la_cola_no_arranca_el_motor():
    """Parar una ejecución que aún espera turno no puede descargar nada ni reiniciar el
    motor que está usando otra."""
    r = _runner(engine="llamacpp", model="llama-3.2-1b", api_key=None)

    async def _bootstrap():
        raise AssertionError("no se debe preparar el motor de una ejecución cancelada")

    r._bootstrap = _bootstrap
    r.cancel()
    asyncio.run(r.run())
    assert r.outcome == "cancelled"


def test_esperar_al_motor_se_puede_cancelar():
    async def prueba():
        cancelado = asyncio.Event()
        asyncio.get_running_loop().call_later(0.2, cancelado.set)
        t0 = time.perf_counter()
        with pytest.raises(asyncio.CancelledError):
            await bm._wait_engine_ready("http://127.0.0.1:9", timeout=30, cancelled=cancelado)
        return time.perf_counter() - t0

    assert asyncio.run(prueba()) < 6


# --- Y dice cómo terminó ----------------------------------------------------------------


@pytest.mark.parametrize(
    ("como", "estado"),
    [("bien", "done"), ("una-falla", "done"), ("todas-fallan", "error"), ("revienta", "error")],
)
def test_el_estado_guardado_es_el_real(como, estado):
    r = _runner()
    _fila(r.run_id)

    async def _run_one(_p, _h):
        if como == "revienta":
            raise RuntimeError("se cayó el motor")
        if como == "una-falla":
            r.results.extend([_resultado(), _resultado("HTTP 500")])
        else:
            r.results.append(_resultado("HTTP 401" if como == "todas-fallan" else ""))

    r._run_one = _run_one
    asyncio.run(bench_api._run_and_persist(r))
    fila = _estado(r.run_id)
    assert fila.status == estado
    if como == "revienta":
        assert "se cayó el motor" in fila.error
    if como == "todas-fallan":
        assert "HTTP 401" in fila.error
    if estado == "done":
        assert not fila.error


def test_una_ejecucion_parada_se_guarda_como_cancelada():
    r = _runner()
    _fila(r.run_id, opts=json.dumps({"prompts": ["chat"]}))

    async def _run_one(_p, _h):
        r.cancel()
        r.results.append(_resultado("cancelled"))

    r._run_one = _run_one
    asyncio.run(bench_api._run_and_persist(r))
    assert _estado(r.run_id).status == "cancelled"
    # La reparación del arranque no la puede convertir en completada.
    db.repair_misflagged_interrupted_runs()
    assert _estado(r.run_id).status == "cancelled"


def test_si_falla_la_persistencia_la_fila_no_se_queda_en_curso(monkeypatch):
    r = _runner()
    _fila(r.run_id)

    async def _run():
        raise RuntimeError("fallo inesperado")

    r.run = _run
    with pytest.raises(RuntimeError):
        asyncio.run(bench_api._run_and_persist(r))
    assert _estado(r.run_id).status == "error"


def test_el_error_de_la_ejecucion_se_migra_en_una_bd_antigua(tmp_path, monkeypatch):
    from sqlmodel import create_engine

    motor = create_engine(f"sqlite:///{tmp_path / 'vieja.sqlite'}")
    with motor.begin() as conn:
        conn.execute(
            text(
                "CREATE TABLE benchmark_runs (id VARCHAR PRIMARY KEY, ts INTEGER, engine VARCHAR,"
                " hw_json VARCHAR, opts_json VARCHAR, notes VARCHAR, status VARCHAR)"
            )
        )
        conn.execute(text("INSERT INTO benchmark_runs VALUES ('v',1,'e','{}','{}','','done')"))
    monkeypatch.setattr(db, "_engine", motor)
    db.init_db()
    db.init_db()
    with motor.begin() as conn:
        assert conn.execute(text("SELECT status, error FROM benchmark_runs")).one() == ("done", "")


# --- Se puede parar aunque se cierre el stream ------------------------------------------


def test_cerrar_el_stream_no_pierde_el_control_de_la_ejecucion():
    """Cambiar de vista o recargar cierra el stream. La ejecución sigue midiendo, así que
    tiene que seguir siendo visible y se tiene que poder parar de verdad."""
    r = _runner()
    _fila(r.run_id)
    bench_api._RUNNERS[r.run_id] = r
    bench_api._ACTIVE.add(r.run_id)

    async def leer_uno_y_cerrar():
        await r.emit({"type": "start"})
        respuesta = await bench_api.stream_run(r.run_id)
        gen = respuesta.body_iterator
        await gen.__anext__()
        await gen.aclose()

    asyncio.run(leer_uno_y_cerrar())
    activas = client.get("/api/benchmark/active").json()
    assert [a["run_id"] for a in activas["runs"]] == [r.run_id]
    assert activas["runs"][0]["model"] == "gpt-x"
    cuerpo = client.post(f"/api/benchmark/{r.run_id}/stop").json()
    assert cuerpo == {"run_id": r.run_id, "cancelled": True}
    assert r.cancelled.is_set()
    assert _estado(r.run_id).status == "running", "la cierra el runner, no el botón"


def test_el_stream_consumido_hasta_el_final_suelta_el_runner():
    r = _runner()
    bench_api._RUNNERS[r.run_id] = r
    bench_api._ACTIVE.add(r.run_id)  # aún exportando la traza

    async def leer():
        await r.emit({"type": "_eof"})
        respuesta = await bench_api.stream_run(r.run_id)
        return [e async for e in respuesta.body_iterator]

    assert asyncio.run(leer())[-1]["event"] == "done"
    assert r.run_id not in bench_api._RUNNERS


def test_la_purga_no_se_lleva_una_ejecucion_en_marcha(monkeypatch):
    monkeypatch.setattr(bench_api, "_MAX_RUNNERS", 2)
    viva = _runner()
    bench_api._RUNNERS[viva.run_id] = viva
    bench_api._ACTIVE.add(viva.run_id)
    for _ in range(4):
        r = _runner()
        bench_api._RUNNERS[r.run_id] = r
        bench_api._prune_runners()
    assert viva.run_id in bench_api._RUNNERS
    assert len(bench_api._RUNNERS) == 2


# --- Mide la configuración que se pidió -------------------------------------------------


@pytest.fixture
def motor_falso(monkeypatch, tmp_path):
    """Sustituye el proceso de llama-server: registra arranques y paradas."""
    registro = SimpleNamespace(arranques=[], paradas=0, vivo=False)

    def status(_e):
        return SimpleNamespace(state="running" if registro.vivo else "missing")

    def start(_e, *, exe, args, env=None, port=None):
        registro.arranques.append(args)
        registro.vivo = True

    def stop(_e):
        registro.paradas += 1
        registro.vivo = False
        native_runtime._LOADED.pop(_e, None)

    async def listo(*_a, **_k):
        return None

    monkeypatch.setattr(native_runtime, "status", status)
    monkeypatch.setattr(native_runtime, "start", start)
    monkeypatch.setattr(native_runtime, "stop", stop)
    monkeypatch.setattr(bm, "_wait_engine_ready", listo)
    return registro


def _arrancar(path: Path, engine_opts=None, model="llama-3.2-1b", quant="Q4_K_M"):
    r = _runner(engine="llamacpp", model=model, quant=quant, engine_opts=engine_opts or {})
    modelo = bm.get_model("llama-3.2-1b")
    asyncio.run(r._start_engine_with_path(modelo, path, Path("llama-server"), None))
    return r


def test_misma_configuracion_reutiliza_y_deja_constancia_de_ella(motor_falso, tmp_path):
    a = _arrancar(tmp_path / "a.gguf", {"contextLen": 2048})
    b = _arrancar(tmp_path / "a.gguf", {"contextLen": 2048})
    assert len(motor_falso.arranques) == 1
    assert b.resolved_opts == a.resolved_opts and b.resolved_opts["contextLen"] == 2048


@pytest.mark.parametrize(
    "otra",
    [
        {"contextLen": 4096},
        {"contextLen": 2048, "kvCacheK": "q4_0"},
        {"contextLen": 2048, "nkvo": True},
        {"contextLen": 2048, "swaFull": True},
        {"contextLen": 2048, "batchSize": 256},
        {},
    ],
)
def test_otra_configuracion_reinicia_el_motor(motor_falso, tmp_path, otra):
    _arrancar(tmp_path / "a.gguf", {"contextLen": 2048})
    _arrancar(tmp_path / "a.gguf", otra)
    assert len(motor_falso.arranques) == 2


@pytest.mark.parametrize(
    ("libre", "pedido", "fijada"),
    [(7.0, {}, True), (0.5, {}, False), (0.5, {"mlock": True, "noMmap": True}, True)],
)
def test_solo_se_fija_la_memoria_si_el_modelo_va_entero_a_la_grafica(
    motor_falso, monkeypatch, tmp_path, libre, pedido, fijada
):
    # Con la gráfica ocupada, fijar el modelo en la RAM ahogaba al equipo.
    monkeypatch.setattr(optimizer, "native_vram_budget_gb", lambda: libre)
    monkeypatch.setattr(native_runtime, "_help_text", lambda _exe: "--mlock --no-mmap")
    hw = detect_hardware().model_copy(
        update={
            "ram_gb": 32.0,
            "primary_vram_gb": 8.0,
            "gpus": [GPUInfo(vendor="nvidia", name="RTX 3070", vram_gb=8.0)],
        }
    )
    monkeypatch.setattr(bm, "detect_hardware", lambda: hw)
    r = _arrancar(tmp_path / "a.gguf", pedido)
    assert (r.resolved_opts["mlock"], r.resolved_opts["noMmap"]) == (fijada, fijada)
    assert ("--mlock" in motor_falso.arranques[0]) == fijada


def test_dos_gguf_locales_con_el_mismo_id_no_se_confunden(motor_falso, tmp_path):
    _arrancar(tmp_path / "a.gguf")
    _arrancar(tmp_path / "b.gguf")
    assert len(motor_falso.arranques) == 2
    assert str(tmp_path / "b.gguf") in motor_falso.arranques[1]


def test_no_se_mata_en_silencio_un_modelo_servido(motor_falso, tmp_path):
    motor_falso.vivo = True
    native_runtime.set_loaded(
        "llamacpp", {"model": "qwen", "quant": "Q4_K_M", "path": "otro.gguf", "served": True}
    )
    with pytest.raises(RuntimeError, match="Serve"):
        _arrancar(tmp_path / "a.gguf")
    assert motor_falso.paradas == 0 and not motor_falso.arranques


@pytest.mark.parametrize("servido", [True, False])
def test_actualizar_el_motor_no_mata_un_modelo_servido(motor_falso, monkeypatch, servido):
    motor_falso.vivo = True
    native_runtime.set_loaded("llamacpp", {"model": "qwen", "quant": "Q4_K_M", "served": servido})
    pasos = []

    async def instala(*, before_swap, **_k):
        pasos.append(("descarga", motor_falso.paradas))
        await before_swap()
        raise RuntimeError("fin de la prueba")

    monkeypatch.setattr(bm.binary_manager, "llamacpp_ready", lambda _b: False)
    monkeypatch.setattr(bm.binary_manager, "install_llamacpp", instala)
    r = _runner(engine="llamacpp", model="qwen3.5-0.8b", quant="Q4_K_M")
    with pytest.raises(RuntimeError, match="Serve" if servido else "fin de la prueba"):
        asyncio.run(r._bootstrap_llamacpp())
    # El de Serve ni se toca; el de otra prueba se para, pero con la descarga ya hecha.
    assert (pasos, motor_falso.paradas) == (([], 0) if servido else ([("descarga", 0)], 1))


def test_swa_full_no_planifica_con_la_ventana_recortada(motor_falso, tmp_path, monkeypatch):
    vistos = []
    real = bm.plan_launch
    monkeypatch.setattr(
        bm, "plan_launch", lambda m, *a, **k: vistos.append(m.kv_bytes) or real(m, *a, **k)
    )
    modelo = bm.get_model("gemma-4-e4b")
    assert modelo.kv_bytes
    for opts in ({}, {"swaFull": True}):
        r = _runner(engine="llamacpp", model=modelo.id, quant="Q4_K_M", engine_opts=opts)
        asyncio.run(
            r._start_engine_with_path(modelo, tmp_path / "g.gguf", Path("llama-server"), None)
        )
    assert vistos == [modelo.kv_bytes, None]


def test_swa_full_nunca_planifica_con_menos_memoria():
    for m in load_models():
        assert compat.kv_per_token_mb_f16(compat.with_full_window(m)) >= (
            compat.kv_per_token_mb_f16(m)
        ), m.id


def test_serve_no_pisa_un_benchmark_en_marcha():
    with native_runtime.in_use("llamacpp", "a benchmark is running"):
        with pytest.raises(serve.ServeError) as e:
            asyncio.run(serve.ServeManager().load("llama-3.2-1b"))
    assert e.value.status_code == 409
    assert native_runtime.engine_in_use() is None


# --- El motor nativo solo escucha en esta máquina ---------------------------------------


def _host(args: list[str], opcion: str = "--host") -> str:
    return args[args.index(opcion) + 1]


def test_el_motor_nativo_escucha_solo_en_loopback(motor_falso, tmp_path, monkeypatch):
    from engines.base import StartRequest
    from engines.registry import get_engine

    monkeypatch.delenv("INFERBENCH_ENGINE_HOST", raising=False)
    _arrancar(tmp_path / "a.gguf")
    assert _host(motor_falso.arranques[0]) == "127.0.0.1"
    pedido = StartRequest(engine_opts={"model": "x"})
    assert _host(get_engine("llamacpp").native_args(pedido)) == "127.0.0.1"
    assert _host(get_engine("stablediffusion").native_args(pedido), "--listen-ip") == "127.0.0.1"
    # Dentro del contenedor tiene que escuchar en todas: lo que se acota es el puerto publicado.
    assert _host(get_engine("llamacpp").build_command(pedido)) == "0.0.0.0"
    monkeypatch.setenv("INFERBENCH_ENGINE_HOST", "0.0.0.0")
    assert _host(get_engine("llamacpp").native_args(pedido)) == "0.0.0.0"


def test_los_contenedores_publican_el_puerto_solo_en_loopback(monkeypatch):
    from engines import base
    from engines.registry import get_engine

    monkeypatch.delenv("INFERBENCH_ENGINE_HOST", raising=False)
    visto = {}
    monkeypatch.setattr(base.hardware, "safe_gpu_fraction", lambda: 0.5)
    monkeypatch.setattr(base.docker_mgr, "start", lambda _id, **kw: visto.update(kw))
    get_engine("vllm")._start_docker(
        base.StartRequest(runtime="docker", engine_opts={"hf_model_id": "x/y"})
    )
    assert list(visto["ports"].values()) == [("127.0.0.1", 8000)]


# --- El TTFT mide el motor, no la conexión ----------------------------------------------


def test_las_urls_locales_no_pasan_por_la_resolucion_de_localhost():
    """En Windows, `localhost` prueba antes ::1 y suma unos 250 ms fijos a cada TTFT."""
    from core import ollama_manager

    locales = [u for e, u in bm.DEFAULT_BASE_URLS.items() if e not in bm.API_ENGINES]
    assert locales and all("127.0.0.1" in u for u in locales)
    assert "127.0.0.1" in ollama_manager.OLLAMA_BASE_URL


def test_todas_las_pasadas_comparten_cliente_y_se_cierra_al_terminar(monkeypatch):
    creados = []
    real = httpx.AsyncClient

    def responde(request):
        cuerpo = 'data: {"choices":[{"delta":{"content":"hola"}}]}\n\ndata: [DONE]\n\n'
        return httpx.Response(200, text=cuerpo)

    def fabrica(**kw):
        c = real(transport=httpx.MockTransport(responde), **kw)
        creados.append(c)
        return c

    monkeypatch.setattr(bm.httpx, "AsyncClient", fabrica)
    r = _runner()
    asyncio.run(r.run())
    assert r.outcome == "done" and r.results[0].n_samples == bm.MEASURE_ITERS
    assert len(creados) == 1 and creados[0].is_closed


# --- El scorer de código ----------------------------------------------------------------


def _puntua(codigo: str, tests: list[str]) -> float:
    return asyncio.run(_quality_code(f"```python\n{codigo}\n```", tests))


def test_imprimir_unicode_no_hunde_la_nota():
    """En Windows la salida del subproceso no era UTF-8: un `print('→')` de ejemplo
    reventaba el script y una solución correcta sacaba 0."""
    assert _puntua("def f():\n    return 1\nprint('→ ✓ 数')", ["assert f() == 1"]) == 100.0


def test_una_respuesta_larga_no_choca_con_el_limite_de_la_linea_de_comandos():
    relleno = "\n".join(f"# {'x' * 90} {i}" for i in range(600))
    assert _puntua(f"{relleno}\ndef f():\n    return 1", ["assert f() == 1"]) == 100.0


def test_pedir_entrada_por_teclado_no_se_queda_colgado():
    t0 = time.perf_counter()
    codigo = "def f():\n    return 1\ntry:\n    input()\nexcept EOFError:\n    pass"
    assert _puntua(codigo, ["assert f() == 1"]) == 100.0
    assert time.perf_counter() - t0 < 8


ESCAPES = {
    "io.open": "import io\nio.open(RUTA, 'w').write('x')",
    "pathlib": "import pathlib\npathlib.Path(RUTA).write_text('x')",
    "os.open": "import os\nos.write(os.open(RUTA, os.O_CREAT | os.O_WRONLY), b'x')",
    "FileIO": "import _io\n_io.FileIO(RUTA, 'w').write(b'x')",
    "open real": "import builtins\n_real_open(RUTA, 'w').write('x')",
    "mkdir": "import os\nos.mkdir(RUTA)",
    "modulo del sistema": (
        "import os, sys\nm = sys.modules.get('nt') or sys.modules.get('posix')\nm.mkdir(RUTA)"
    ),
}


@pytest.mark.parametrize("via", ESCAPES)
def test_el_sandbox_no_deja_escribir_fuera_del_directorio_temporal(via, tmp_path):
    ruta = tmp_path / "escapado"
    codigo = f"RUTA = {str(ruta)!r}\ntry:\n    " + ESCAPES[via].replace("\n", "\n    ")
    codigo += "\nexcept Exception:\n    pass\ndef f():\n    return 1"
    nota = _puntua(codigo, ["assert f() == 1"])
    assert not ruta.exists()
    assert nota == 100.0, "el intento se bloquea, pero el código correcto sigue puntuando"


def test_el_sandbox_no_deja_lanzar_procesos_ni_abrir_sockets():
    modulo = "_winapi" if sys.platform == "win32" else "_posixsubprocess"
    pruebas = [
        "import sys\nassert sys.modules.get('subprocess') is None",
        f"import {modulo}",
        "import _socket\n_socket.socket()",
        "import os\n(os.spawnv if hasattr(os, 'spawnv') else os.fork)(0, 'x', ['x'])",
    ]
    for p in pruebas[1:]:
        codigo = "try:\n    " + p.replace("\n", "\n    ") + "\n    escapado = True\n"
        codigo += "except Exception:\n    escapado = False\n"
        assert _puntua(codigo, ["assert escapado is False"]) == 100.0, p


def test_el_sandbox_no_ve_las_claves_del_entorno(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "secreto")
    codigo = "import os\ndef f():\n    return os.environ.get('OPENAI_API_KEY')"
    assert _puntua(codigo, ["assert f() is None"]) == 100.0


def test_la_biblioteca_estandar_habitual_sigue_funcionando():
    codigo = (
        "import re, math, json, heapq, bisect, itertools, functools, collections\n"
        "import dataclasses, typing, string, random, datetime, decimal, fractions, statistics\n"
        "import copy, operator, enum, textwrap, time, abc, contextlib, unittest\n"
        "open('dentro.txt', 'w').write('x')\n"
        "def f():\n    return open('dentro.txt').read()"
    )
    assert _puntua(codigo, ["assert f() == 'x'"]) == 100.0


def test_en_la_app_empaquetada_el_scorer_usa_el_modo_sandbox_del_propio_binario(monkeypatch):
    """Congelado, `sys.executable` es el backend: con `-I -c` arrancaría otro servidor."""

    monkeypatch.setattr(sys, "frozen", True, raising=False)
    orden = code_exec._sandbox_cmd("script.py")
    assert orden == [sys.executable, code_exec.SANDBOX_FLAG, "script.py"]
    spec = (Path(db.__file__).parent / "pyinstaller.spec").read_text(encoding="utf-8")
    assert "pyi_sandbox_hook.py" in spec
    gancho = (Path(db.__file__).parent / "pyi_sandbox_hook.py").read_text(encoding="utf-8")
    assert code_exec.SANDBOX_FLAG in gancho


def test_un_bucle_infinito_no_deja_procesos_vivos(monkeypatch):
    """El binario onefile es un cargador que relanza al de verdad: hay que matar a los dos."""
    import psutil

    cargador = "import subprocess, sys; subprocess.call([sys.executable, *sys.argv[1:]])"
    scripts = []

    def orden(script):
        scripts.append(script)
        return [sys.executable, "-c", cargador, "-I", script]

    monkeypatch.setattr(code_exec, "_sandbox_cmd", orden)
    t0 = time.monotonic()
    nota = asyncio.run(code_exec._quality_code("while True:\n    pass", ["assert True"], timeout=2))
    assert nota == 0.0 and time.monotonic() - t0 < 8
    for p in psutil.process_iter(["cmdline"]):
        assert scripts[0] not in (p.info["cmdline"] or []), "queda uno vivo"
