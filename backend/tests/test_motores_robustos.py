"""Arranque, parada y convivencia de los motores. Ningún test lanza un motor de verdad."""

from __future__ import annotations

import asyncio
import socket
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import api.benchmark as bench_api
import api.engines as engines_api
import api.quality as quality_api
import db
from core import docker_mgr, native_runtime, optimizer, serve
from core.benchmark import BenchmarkRequest, BenchmarkRunner, ResultPayload
from core.models_catalog import get_model, load_models
from engines.base import StartRequest
from engines.registry import get_engine
from main import app

client = TestClient(app)


# --- Opciones de memoria: cada versión de llama-server habla su dialecto -----------------


@pytest.mark.parametrize(
    ("mlock", "no_mmap", "viejo", "nuevo"),
    [
        (False, False, [], []),
        (True, False, ["--mlock"], ["--load-mode", "mmap+mlock"]),
        (True, True, ["--mlock", "--no-mmap"], ["--load-mode", "mlock"]),
        (False, True, ["--no-mmap"], ["--load-mode", "none"]),
    ],
)
def test_las_opciones_de_memoria_son_las_que_entiende_el_binario(
    monkeypatch, mlock, no_mmap, viejo, nuevo
):
    ayuda = {"viejo": "--mlock  --mmap, --no-mmap", "nuevo": "-lm, --load-mode [auto|none|mmap]"}
    monkeypatch.setattr(native_runtime, "_help_text", lambda exe: ayuda[exe.name])
    pide = dict(mlock=mlock, no_mmap=no_mmap)
    assert native_runtime.memory_flags(Path("viejo"), **pide) == viejo
    assert native_runtime.memory_flags(Path("nuevo"), **pide) == nuevo
    assert native_runtime.memory_flags(None, **pide) == nuevo, "la imagen de Docker es reciente"


def test_si_no_se_puede_leer_la_ayuda_se_usan_las_opciones_de_siempre():
    ruta = Path("no-existe-llama-server")
    assert native_runtime.memory_flags(ruta, mlock=True, no_mmap=False) == ["--mlock"]


# --- Plan de arranque --------------------------------------------------------------------


def _plan(monkeypatch, libre, total, ctx=None, extra_gb=0.0):
    from core.hardware import detect_hardware

    monkeypatch.setattr(optimizer, "native_vram_budget_gb", lambda: libre)
    monkeypatch.setattr(optimizer, "gpu_memory_gb", lambda: (libre, total))
    hw = detect_hardware().model_copy(update={"primary_vram_gb": 8.0, "ram_gb": 32.0})
    return optimizer.plan_launch(
        get_model("llama-3.1-8b"),
        hw,
        quant="Q4_K_M",
        kv_k="f16",
        kv_v="f16",
        ctx=ctx,
        extra_gb=extra_gb,
    )


def test_con_la_gpu_llena_no_se_planifica_con_la_vram_total(monkeypatch):
    lleno = _plan(monkeypatch, 0.0, 8.0)
    assert lleno.ngl == 0, "sin VRAM libre no puede haber capas en GPU"
    sin_medida = _plan(monkeypatch, 0.0, 0.0)
    assert sin_medida.vram_budget_gb is None and sin_medida.ngl > 0


def test_un_contexto_fijado_recalcula_las_capas(monkeypatch):
    assert _plan(monkeypatch, 7.0, 8.0).ngl == 999
    fijado = _plan(monkeypatch, 7.0, 8.0, ctx=32768)
    assert fijado.ctx == 32768 and 0 < fijado.ngl < 33


# --- Puerto, candado y cierre ------------------------------------------------------------


def test_no_se_arranca_si_el_puerto_es_de_otro_programa():
    """Con otro servidor en el puerto, sus respuestas pasarían por las del motor."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        s.listen()
        with pytest.raises(RuntimeError, match="already in use"):
            native_runtime.start(
                "motor-test", exe=Path(sys.executable), args=["-V"], port=s.getsockname()[1]
            )
    assert native_runtime.status("motor-test").state == "missing"


def test_al_cerrar_la_app_se_paran_los_motores(monkeypatch):
    monkeypatch.setattr(docker_mgr, "stop_all", lambda: None)
    native_runtime.start(
        "motor-test", exe=Path(sys.executable), args=["-c", "import time; time.sleep(60)"]
    )
    proc = native_runtime._PROCS["motor-test"]
    try:
        with TestClient(app):
            assert proc.poll() is None
        assert proc.poll() is not None
    finally:
        native_runtime.stop("motor-test")


def test_shutdown_cancela_lo_que_se_esta_midiendo(monkeypatch):
    paradas = []
    monkeypatch.setattr(docker_mgr, "stop_all", lambda: paradas.append("docker"))
    monkeypatch.setattr(native_runtime, "stop_all", lambda: paradas.append("nativo"))
    r = BenchmarkRunner(BenchmarkRequest(engine="openai", model="x"))
    bench_api._RUNNERS[r.run_id] = r
    bench_api._ACTIVE.add(r.run_id)
    try:
        assert client.post("/api/system/shutdown").status_code == 202
    finally:
        bench_api._RUNNERS.clear()
        bench_api._ACTIVE.clear()
    assert r.cancelled.is_set() and sorted(paradas) == ["docker", "nativo"]


def test_una_web_ajena_no_puede_dar_ordenes(monkeypatch):
    """CORS le impide leer la respuesta, no enviar el POST."""
    monkeypatch.setattr(docker_mgr, "stop_all", lambda: None)
    ajena = {"origin": "https://ejemplo.com"}
    assert client.post("/api/system/shutdown", headers=ajena).status_code == 403
    assert client.post("/api/serve/unload", headers=ajena).status_code == 403
    # `null`: un iframe aislado, que cualquier web puede crear.
    for mala in ("null", "http://[::1", "http://localhost.ejemplo.com"):
        r = client.post("/api/system/shutdown", headers={"origin": mala})
        assert r.status_code == 403, mala
    for propia in ("http://localhost:5173", "http://127.0.0.1:7777", "app://.", "file://"):
        r = client.get("/api/modules", headers={"origin": propia})
        assert r.status_code == 200, propia


# --- Docker ------------------------------------------------------------------------------


class _DockerFalso:
    """Como docker-py: `run` crea el contenedor y DESPUÉS lo arranca."""

    def __init__(self, error: str):
        self.error, self.existe = error, False
        self.containers = self.images = self

    def get(self, _name):
        if not self.existe:
            raise docker_mgr.NotFound("no existe")
        return self

    def remove(self, force=False):
        self.existe = False

    def run(self, device_requests=None, **_kw):
        if self.existe:
            raise docker_mgr.APIError("409 Conflict: name is already in use")
        self.existe = True
        if device_requests:
            raise docker_mgr.APIError(self.error)
        return self

    status, short_id, attrs = "running", "abc", {}

    def reload(self):
        pass


def _arranca_docker(monkeypatch, error):
    falso = _DockerFalso(error)
    monkeypatch.setattr(docker_mgr, "_client", lambda: falso)
    monkeypatch.setattr(docker_mgr, "_STARTED", set())
    return falso, lambda: docker_mgr.start("vllm", "img", gpu=True, pull_if_missing=False)


def test_sin_runtime_de_gpu_se_reintenta_en_cpu(monkeypatch):
    _, arranca = _arranca_docker(monkeypatch, "could not select device driver")
    assert arranca().gpu is False
    assert docker_mgr._STARTED == {"vllm"}


def test_un_arranque_fallido_no_deja_el_contenedor_a_medias(monkeypatch):
    falso, arranca = _arranca_docker(monkeypatch, "port is already allocated")
    with pytest.raises(docker_mgr.APIError, match="already allocated"):
        arranca()
    assert falso.existe is False and not docker_mgr._STARTED


def test_cada_imagen_guarda_los_modelos_donde_los_busca():
    destinos = {
        e: [v["bind"] for v in get_engine(e).build_volumes(StartRequest()).values()]
        for e in ("vllm", "sglang", "tgi", "ollama")
    }
    assert destinos == {
        "vllm": ["/root/.cache/huggingface"],
        "sglang": ["/root/.cache/huggingface"],
        "tgi": ["/data"],
        "ollama": ["/root/.ollama"],
    }


# --- Una instalación por motor -----------------------------------------------------------


def test_dos_vistas_instalando_comparten_la_misma_descarga(monkeypatch):
    lanzadas = []

    async def prueba():
        seguir = asyncio.Event()

        async def instala(progress):
            lanzadas.append(1)
            await progress({"phase": "downloading", "pct": 40})
            await seguir.wait()
            return Path("llama-server")

        monkeypatch.setattr(engines_api.binary_manager, "install_llamacpp", instala)
        a = (await engines_api.install_engine("llamacpp")).body_iterator
        assert (await a.__anext__())["event"] == "downloading"
        await a.aclose()  # el usuario cambia de vista
        en_curso = engines_api._summarize(get_engine("llamacpp")).installing
        b = (await engines_api.install_engine("llamacpp")).body_iterator
        primero = (await b.__anext__())["event"]
        seguir.set()
        return en_curso, [primero, *[e["event"] async for e in b]]

    en_curso, eventos = asyncio.run(prueba())
    assert len(lanzadas) == 1
    assert en_curso["pct"] == 40
    assert eventos == ["downloading", "ready", "done"]
    assert not engines_api._INSTALLS


def test_arrancar_un_motor_a_mano_no_pisa_un_benchmark():
    with native_runtime.in_use("vllm", "A benchmark is running."):
        assert client.post("/api/engines/llamacpp/start", json={}).status_code == 409


# --- Serve -------------------------------------------------------------------------------


def _config(monkeypatch, model_id, existentes, quant=None):
    async def existe(_repo, fichero):
        return any(q in fichero for q in existentes)

    monkeypatch.setattr(serve.model_manager, "hf_file_exists", existe)
    monkeypatch.setattr(serve.model_manager, "gguf_installed", lambda *_: False)
    mgr = serve.ServeManager()
    mgr._hw = serve.detect_hardware().model_copy(update={"primary_vram_gb": 8.0, "ram_gb": 32.0})
    return asyncio.run(mgr._pick_config("llamacpp", get_model(model_id), quant))


def test_serve_elige_una_cuantizacion_que_existe(monkeypatch):
    assert _config(monkeypatch, "llama-3.1-8b", ["Q5_K_M", "IQ1_S"]).quant == "Q5_K_M"
    with pytest.raises(serve.ServeError, match="published"):
        _config(monkeypatch, "llama-3.1-8b", [])


def test_serve_respeta_la_cuantizacion_pedida(monkeypatch):
    assert _config(monkeypatch, "llama-3.1-8b", [], quant="Q3_K_M").quant == "Q3_K_M"


def test_serve_parado_no_mata_el_motor_de_un_benchmark(monkeypatch):
    paradas = []
    monkeypatch.setattr(native_runtime, "stop", lambda e, outsider=False: paradas.append(e))
    mgr = serve.ServeManager()
    for cargado, esperado in (({"model": "x"}, []), ({"model": "x", "served": True}, ["llamacpp"])):
        paradas.clear()
        mgr.engine = "llamacpp"
        native_runtime.set_loaded("llamacpp", cargado)
        asyncio.run(mgr.unload())
        assert paradas == esperado
    native_runtime.set_loaded("llamacpp", None)


@pytest.mark.parametrize("model_id", [m.id for m in load_models() if m.is_image])
def test_una_imagen_se_genera_con_los_parametros_de_su_modelo(monkeypatch, model_id):
    enviado = {}

    class Cliente:
        def __init__(self, **_):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            return None

        async def post(self, _url, json):
            enviado.update(json)
            return SimpleNamespace(status_code=200, json=lambda: {"images": ["AAAA"]})

    monkeypatch.setattr(serve.httpx, "AsyncClient", Cliente)
    mgr = serve.ServeManager()
    mgr.model_id, mgr.engine, mgr.modality, mgr.phase = (
        model_id,
        "stablediffusion",
        "image",
        "ready",
    )
    monkeypatch.setattr(mgr, "_engine_running", lambda: True)
    asyncio.run(mgr.generate(prompt="un gato"))
    spec = get_model(model_id).image
    assert (enviado["steps"], enviado["cfg_scale"]) == (spec.default_steps, spec.default_cfg_scale)
    assert (enviado["width"], enviado["height"]) == tuple(spec.default_size)
    assert mgr.status_dict()["image_defaults"]["steps"] == spec.default_steps
    asyncio.run(mgr.generate(prompt="un gato", steps=9))
    assert enviado["steps"] == 9


# --- Calidad, historial y reenganche -----------------------------------------------------


def test_solo_una_medida_de_calidad_a_la_vez(monkeypatch):
    monkeypatch.setattr(quality_api.ppl, "instalado", lambda: True)
    m = SimpleNamespace(path="x.gguf")
    monkeypatch.setattr(quality_api, "_agrupar_por_modelo", lambda: {"m": {"Q4": m, "Q8": m}})
    monkeypatch.setitem(quality_api._TAREAS, "j1", SimpleNamespace(done=lambda: False))
    monkeypatch.setitem(quality_api._MODELOS, "j1", "m")
    assert client.get("/api/quality/active").json() == {"job": {"id": "j1", "modelo": "m"}}
    assert client.post("/api/quality/measure", json={"modelo": "m"}).status_code == 409
    quality_api._TAREAS.pop("j1")
    assert client.get("/api/quality/active").json() == {"job": None}
    with native_runtime.in_use("llamacpp", "A benchmark is running."):
        assert client.post("/api/quality/measure", json={"modelo": "m"}).status_code == 409


def test_un_benchmark_no_mide_mientras_se_mide_la_calidad():
    r = BenchmarkRunner(BenchmarkRequest(engine="llamacpp", model="llama-3.2-1b"))

    async def no_debe_correr():
        raise AssertionError("ha empezado a medir")

    r._run = no_debe_correr  # si el bloqueo falla, que no arranque un motor de verdad
    with native_runtime.in_use("llamacpp", "A quantization measurement is running."):
        asyncio.run(r.run())
    assert r.outcome == "error" and "quantization" in r.error


def test_no_se_borra_una_ejecucion_en_marcha():
    db.init_db()
    with db.get_session() as s:
        s.add(db.BenchmarkRun(id="viva", ts=1, engine="e", hw_json="{}", opts_json="{}"))
        s.commit()
    try:
        assert client.delete("/api/history/viva").status_code == 409
    finally:
        with db.get_session() as s:
            fila = s.get(db.BenchmarkRun, "viva")
            assert fila is not None
            s.delete(fila)
            s.commit()


def test_al_reengancharse_se_recibe_lo_ya_medido_una_sola_vez():
    async def prueba():
        r = BenchmarkRunner(BenchmarkRequest(engine="openai", model="x"))
        r.total = 4
        bench_api._RUNNERS[r.run_id] = r
        res = ResultPayload(
            model_id="x",
            prompt_id="chat",
            tps=1,
            ttft_ms=1,
            vram_gb=0,
            ram_gb=0,
            quality=1,
            cost=0,
            ctx_used=1,
            raw_output="",
        )
        r.results.append(res)
        await r.emit({"type": "result", "result": res.model_dump()})
        await r.emit({"type": "done", "run_id": r.run_id})
        await r.emit({"type": "_eof"})
        resp = await bench_api.stream_run(r.run_id, resume=True)
        return [e["event"] async for e in resp.body_iterator]

    assert asyncio.run(prueba()) == ["start", "result", "done", "done"]


def test_parar_en_la_cola_no_espera_a_la_otra_ejecucion(monkeypatch):
    async def prueba():
        lock = bench_api._engine_lock("llamacpp")
        assert lock is bench_api._engine_lock("vllm"), "comparten GPU: comparten turno"
        assert lock is not bench_api._engine_lock("openai")
        async with lock:
            r = BenchmarkRunner(BenchmarkRequest(engine="llamacpp", model="llama-3.2-1b"))
            tarea = asyncio.create_task(bench_api._run_and_persist(r))
            await asyncio.sleep(0.05)
            assert not tarea.done()
            r.cancel()
            await asyncio.wait_for(tarea, 3)
            assert lock.locked(), "el turno sigue siendo de la otra"
        assert not lock.locked()
        return r

    monkeypatch.setattr(bench_api, "_ENGINE_LOCKS", {})
    monkeypatch.setattr(bench_api.module_state, "is_enabled", lambda _m: False)
    db.init_db()
    assert asyncio.run(prueba()).outcome == "cancelled"


# --- Quien no mide cede ante quien mide, también a mitad de camino -----------------------


def test_un_arranque_que_llega_tarde_no_pisa_una_medicion():
    """El 409 de la API se comprueba antes de descargar: hay que repetirlo al arrancar."""
    exe, args = Path(sys.executable), ["-c", "import time; time.sleep(60)"]
    with native_runtime.in_use("motor-test", "A benchmark is running."):
        native_runtime.start("motor-test", exe=exe, args=args)
        try:
            with pytest.raises(native_runtime.EngineBusyError):
                native_runtime.start("motor-test", exe=exe, args=args, outsider=True)
            with pytest.raises(native_runtime.EngineBusyError):
                native_runtime.stop("motor-test", outsider=True)
            assert native_runtime.status("motor-test").state == "running"
        finally:
            native_runtime.stop("motor-test")


def test_un_contenedor_que_llega_tarde_no_pisa_una_medicion(monkeypatch):
    falso, _ = _arranca_docker(monkeypatch, "da igual")
    falso.existe = True  # el de la medición
    with native_runtime.in_use("vllm", "A benchmark is running."):
        with pytest.raises(native_runtime.EngineBusyError):
            docker_mgr.start("vllm", "img", pull_if_missing=False, guard=native_runtime.check_free)
    assert falso.existe


def test_la_api_de_motores_se_identifica_como_ajena(monkeypatch):
    visto = {}

    async def start(req, progress=None, **kw):
        visto.update(kw)
        raise native_runtime.EngineBusyError("A benchmark is running.")

    monkeypatch.setattr(get_engine("llamacpp"), "start", start)
    assert client.post("/api/engines/llamacpp/start", json={}).status_code == 409
    assert visto == {"outsider": True}


def test_serve_para_el_motor_residual_antes_de_planificar(monkeypatch):
    """Lo dejó un benchmark con «no detener»: su VRAM contaba y el modelo acababa en CPU."""
    orden = []
    monkeypatch.setattr(
        native_runtime, "stop", lambda e, outsider=False: orden.append((e, outsider))
    )

    def plan(*_a, **_k):
        orden.append("plan")
        return optimizer.LaunchPlan(ctx=4096, ngl=999, ngl_mode="full")

    monkeypatch.setattr(serve, "plan_launch", plan)
    monkeypatch.setattr(serve.binary_manager, "llamacpp_fully_installed", lambda: True)
    monkeypatch.setattr(serve.model_manager, "gguf_installed", lambda *_: True)

    def start(*_a, **kw):
        orden.append(("start", kw["outsider"]))
        raise native_runtime.EngineBusyError("A benchmark is running.")

    monkeypatch.setattr(native_runtime, "start", start)

    async def prueba():
        mgr = serve.ServeManager()
        await mgr.load("llama-3.1-8b", quant="Q4_K_M")
        await mgr._task
        return mgr

    mgr = asyncio.run(prueba())
    para = [("llamacpp", True), ("stablediffusion", True)]
    # y si al arrancar hay una medición, no toca su motor
    assert orden == [*para, "plan", *para, "plan", ("start", True)]
    assert mgr.phase == "error" and "benchmark" in mgr.message


def test_serve_no_da_por_suyo_el_motor_de_otro(monkeypatch):
    monkeypatch.setattr(native_runtime, "status", lambda _e: SimpleNamespace(state="running"))
    mgr = serve.ServeManager()
    mgr.model_id, mgr.engine, mgr.phase = "llama-3.1-8b", "llamacpp", "ready"
    native_runtime.set_loaded("llamacpp", {"model": "llama-3.1-8b", "served": True})
    try:
        assert mgr.status_dict()["served"] is True
        native_runtime.set_loaded("llamacpp", {"model": "qwen2.5-0.5b"})
        assert mgr.status_dict()["served"] is False
    finally:
        native_runtime.set_loaded("llamacpp", None)


def test_no_se_mide_con_otro_modelo_servido_en_la_misma_gpu(monkeypatch):
    monkeypatch.setattr(native_runtime, "status", lambda _e: SimpleNamespace(state="running"))
    r = BenchmarkRunner(BenchmarkRequest(engine="llamacpp", model="llama-3.2-1b"))

    async def no_debe_correr():
        raise AssertionError("ha empezado a medir")

    r._run = no_debe_correr
    native_runtime.set_loaded("stablediffusion", {"model": "sd-turbo", "served": True})
    try:
        asyncio.run(r.run())
    finally:
        native_runtime.set_loaded("stablediffusion", None)
    assert r.outcome == "error" and "sd-turbo" in r.error


def test_cerrar_espera_a_un_arranque_a_medias(monkeypatch):
    import threading

    dentro, sigue = threading.Event(), threading.Event()

    def lento(_port):
        dentro.set()
        sigue.wait(10)
        return False

    monkeypatch.setattr(native_runtime, "_port_busy", lento)
    args = ["-c", "import time; time.sleep(60)"]
    h = threading.Thread(
        target=lambda: native_runtime.start(
            "motor-test", exe=Path(sys.executable), args=args, port=1
        )
    )
    h.start()
    assert dentro.wait(10)
    cierre = threading.Thread(target=native_runtime.stop_all)
    cierre.start()
    time.sleep(0.2)
    sigue.set()
    h.join(20)
    cierre.join(20)
    try:
        assert "motor-test" not in native_runtime._PROCS
    finally:
        native_runtime.stop("motor-test")


def test_el_proyector_de_vision_cuenta_en_el_plan(monkeypatch):
    sin = _plan(monkeypatch, 6.0, 8.0)
    con = _plan(monkeypatch, 6.0, 8.0, extra_gb=1.0)
    assert con.ctx < sin.ctx or con.ngl < sin.ngl


def test_soluciones_correctas_que_sacaban_cero():
    from core.bench.code_exec import _quality_code

    codigo = "from __future__ import annotations\ndef f(n: int | None) -> int:\n    return n"
    assert asyncio.run(_quality_code(codigo, ["assert f(1) == 1"])) == 100.0


def test_la_clave_del_juez_no_llega_a_la_base_de_datos():
    import json

    from sqlalchemy import text

    import db
    from core.benchmark import SECRETOS

    juez = {"mode": "api", "base_url": "https://api.openai.com", "model": "m", "api_key": "sk-x"}
    req = BenchmarkRequest(engine="openai", model="m", api_key="sk-y", judge=juez)
    assert "sk-" not in req.model_dump_json(exclude=SECRETOS)

    db.init_db()
    with db._engine.begin() as c:
        for id_, opts in (("vieja", json.dumps({"judge": juez, "x": 1})), ("rota", "{no es json")):
            c.execute(
                text(
                    "INSERT INTO benchmark_runs (id, ts, engine, hw_json, opts_json, notes, status, error) "
                    "VALUES (:i, 0, 'openai', '{}', :o, '', 'done', '')"
                ),
                {"i": id_, "o": opts},
            )
    try:
        db._migrate()
        with db._engine.begin() as c:
            filas = dict(c.execute(text("SELECT id, opts_json FROM benchmark_runs")).fetchall())
        assert "sk-x" not in filas["vieja"] and json.loads(filas["vieja"])["x"] == 1
        assert filas["rota"] == "{no es json"
    finally:
        with db._engine.begin() as c:
            c.execute(text("DELETE FROM benchmark_runs WHERE id IN ('vieja', 'rota')"))


def test_unload_no_mata_un_benchmark_a_medio_arrancar():
    """Entre arrancar el motor y registrar el modelo, `get_loaded()` es None."""
    exe, args = Path(sys.executable), ["-c", "import time; time.sleep(60)"]
    mgr = serve.ServeManager()
    mgr.engine, mgr.phase = "llamacpp", "error"
    with native_runtime.in_use("llamacpp", "A benchmark is running."):
        native_runtime.start("llamacpp", exe=exe, args=args)
        try:
            asyncio.run(mgr.unload())
            assert native_runtime.status("llamacpp").state == "running"
        finally:
            native_runtime.stop("llamacpp")
    assert mgr.phase == "idle"


def test_cerrar_durante_la_descarga_de_la_imagen_no_deja_contenedor(monkeypatch):
    falso, _ = _arranca_docker(monkeypatch, "da igual")
    falso.existe = False

    def descarga(_imagen):
        docker_mgr.stop_all()  # la app se cierra mientras tanto

    monkeypatch.setattr(falso, "images", SimpleNamespace(get=descarga), raising=False)
    with pytest.raises(RuntimeError, match="shutting down"):
        docker_mgr.start("vllm", "img")
    assert not falso.existe
