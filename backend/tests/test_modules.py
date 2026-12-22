"""Registro de módulos y panel de control (`modules/`, `api/modules.py`, guarda de `main.py`).

Todo corre contra la BD del arnés (ver conftest.py): la tabla `module_state` vive en el
mismo SQLite, así que estos tests no pueden leer ni escribir lo que el usuario tenga
apagado en su máquina. La fixture `_modulos_limpios` deja la tabla vacía antes y después de
cada test: la BD del arnés es una sola por sesión y un módulo apagado que se quedase así
tumbaría los tests de otros ficheros con un 503.
"""

from __future__ import annotations

import asyncio
from dataclasses import replace
import importlib
import tomllib
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

import api.benchmark as bench_api
import api.quality as quality_api
import db
import mcp_server
from main import app
from modules import registry, state

BACKEND = Path(__file__).resolve().parent.parent

# Sin `with`: no arranca el lifespan. Es el caso difícil (el de test_serve.py): la guarda
# tiene que funcionar leyendo el estado en cada petición, no en el arranque.
client = TestClient(app)


def _vaciar() -> None:
    with db._engine.begin() as conn:
        conn.execute(text("DELETE FROM module_state"))
    state.reset_cache()


@pytest.fixture(autouse=True)
def _modulos_limpios():
    _vaciar()
    yield
    _vaciar()
    bench_api._ACTIVE.clear()
    bench_api._SWEEPS.clear()


def _put(module_id: str, enabled: bool):
    return client.put(f"/api/modules/{module_id}", json={"enabled": enabled})


# --- La tabla es coherente ---------------------------------------------------------------


def test_las_dependencias_apuntan_a_modulos_que_existen_y_no_hay_ciclos():
    ids = {m.id for m in registry.MODULES}
    assert len(ids) == len(registry.MODULES), "hay ids de módulo repetidos"
    for m in registry.MODULES:
        for dep in m.requires:
            assert dep in ids, f"{m.id} requiere un módulo que no existe: {dep}"
        # Si hubiera un ciclo, el cierre hacia arriba volvería a pasar por el propio módulo
        # como dependencia de alguien de su cadena.
        cadena = state._closure_up(m.id)
        for otro in cadena[1:]:
            assert m.id not in registry.get(otro).requires, f"ciclo entre {m.id} y {otro}"


def test_un_modulo_base_no_depende_de_uno_que_se_puede_apagar():
    for m in registry.MODULES:
        if m.core:
            for dep in m.requires:
                assert registry.get(dep).core, f"el módulo base {m.id} depende de {dep}"


def test_cada_router_de_api_pertenece_a_un_modulo_y_solo_a_uno():
    """Un fichero nuevo en api/ que nadie registre no llegaría a montarse; y uno registrado
    dos veces se montaría dos veces."""
    for fichero in sorted((BACKEND / "api").glob("*.py")):
        if fichero.stem in ("__init__", "modules"):  # el panel lo monta main.py a mano
            continue
        router = importlib.import_module(f"api.{fichero.stem}").router
        duenos = [m.id for m in registry.MODULES if any(r is router for r in m.routers)]
        assert len(duenos) == 1, f"api/{fichero.name}: dueños {duenos}, tiene que haber uno"


def test_toda_ruta_montada_tiene_modulo():
    """La guarda decide por prefijo. Una ruta sin dueño no se podría apagar nunca, y un
    router cuyo prefijo no esté declarado en su módulo se colaría con el módulo apagado."""
    propias_de_fastapi = {"/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc"}
    # Del esquema y no de `app.routes`: las versiones nuevas de FastAPI guardan ahí los
    # routers incluidos como un objeto sin `path`.
    rutas = set(app.openapi()["paths"])
    rutas |= {r.path for r in app.routes if hasattr(r, "path")}
    assert "/api/health" in rutas and "/api/benchmark/run" in rutas
    for ruta in rutas - propias_de_fastapi:
        assert registry.module_for_path(ruta) is not None, f"ruta sin módulo: {ruta}"


def test_las_rutas_de_un_router_caen_en_los_prefijos_de_su_modulo():
    for m in registry.MODULES:
        for router in m.routers:
            for ruta in router.routes:
                dueno = registry.module_for_path(ruta.path)
                assert dueno is m, f"{ruta.path} es de {m.id} pero la guarda la da a {dueno}"


def test_el_prefijo_casa_entero_no_por_arranque():
    assert registry.module_for_path("/api/serve/status").id == "serve"
    assert registry.module_for_path("/api/serve").id == "serve"
    assert registry.module_for_path("/api/served") is None
    assert registry.module_for_path("/mcp/").id == "mcp"


def test_el_registro_es_estatico():
    """PyInstaller no sigue imports dinámicos: con ellos la app instalada arrancaría sin
    rutas y en desarrollo no se notaría."""
    fuente = (BACKEND / "modules" / "registry.py").read_text(encoding="utf-8")
    codigo = "\n".join(
        linea for linea in fuente.splitlines() if not linea.lstrip().startswith("#")
    ).split('"""', 2)[2]
    for prohibido in ("import_module(", "iter_modules(", "__import__("):
        assert prohibido not in codigo, f"registry.py usa {prohibido}"


def test_el_paquete_modules_se_instala():
    proyecto = tomllib.loads((BACKEND / "pyproject.toml").read_text(encoding="utf-8"))
    assert "modules" in proyecto["tool"]["setuptools"]["packages"]


# --- El panel ----------------------------------------------------------------------------


def test_por_defecto_esta_todo_encendido():
    r = client.get("/api/modules")
    assert r.status_code == 200
    modulos = r.json()
    assert {m["id"] for m in modulos} == {m.id for m in registry.MODULES}
    assert all(m["enabled"] for m in modulos)


def test_apagar_un_modulo_corta_sus_rutas_y_encenderlo_las_devuelve():
    assert client.get("/api/history").status_code == 200

    r = _put("history", False)
    assert r.status_code == 200
    assert r.json()["changed"] == ["history"]

    cortada = client.get("/api/history")
    assert cortada.status_code == 503
    assert cortada.json()["code"] == "module_disabled"
    assert cortada.json()["module"] == "history"
    # Lo demás sigue en pie.
    assert client.get("/api/modules").status_code == 200
    assert client.get("/api/health").status_code == 200

    assert _put("history", True).json()["changed"] == ["history"]
    assert client.get("/api/history").status_code == 200


def test_el_estado_sobrevive_a_un_reinicio():
    _put("quality", False)
    with db._engine.begin() as conn:
        filas = dict(conn.execute(text("SELECT id, enabled FROM module_state")).fetchall())
    assert filas == {"quality": 0}

    state.reset_cache()  # lo que pasa al arrancar de nuevo: no hay nada en memoria
    assert state.is_enabled("quality") is False
    assert client.get("/api/quality/results").status_code == 503


def test_un_modulo_base_no_se_puede_apagar():
    for m in registry.MODULES:
        if m.core:
            r = _put(m.id, False)
            assert r.status_code == 400, m.id
            assert state.is_enabled(m.id)


def test_modulo_desconocido_es_404():
    assert _put("no-existe", False).status_code == 404
    assert state.is_enabled("no-existe") is False


def test_apagar_serve_arrastra_a_mcp_y_encender_mcp_arrastra_a_serve():
    r = _put("serve", False)
    assert sorted(r.json()["changed"]) == ["mcp", "serve"]
    assert client.get("/api/serve/status").status_code == 503
    assert client.get("/mcp/").status_code == 503

    r = _put("mcp", True)
    assert sorted(r.json()["changed"]) == ["mcp", "serve"]
    assert client.get("/api/serve/status").status_code == 200


def test_encender_lo_requerido_no_enciende_lo_que_dependia_de_ello():
    """Apagar arrastra hacia abajo, pero volver a encender la base no decide por el
    usuario lo que cuelga de ella."""
    _put("serve", False)
    r = _put("serve", True)
    assert r.json()["changed"] == ["serve"]
    assert state.is_enabled("mcp") is False


def test_un_benchmark_en_curso_impide_apagar_el_modulo():
    bench_api._ACTIVE.add("run-en-curso")
    r = _put("benchmark", False)
    assert r.status_code == 409
    assert state.is_enabled("benchmark")
    # ...y tampoco se cuela por un dependiente: no se ha escrito nada.
    assert state.is_enabled("lookspan")

    bench_api._ACTIVE.clear()
    assert _put("benchmark", False).status_code == 200


def test_un_barrido_entre_dos_runs_tambien_cuenta_como_ocupado():
    bench_api._SWEEPS["s1"] = bench_api.SweepState(id="s1", queue=["Q4_K_M", "Q8_0"])
    assert _put("benchmark", False).status_code == 409
    bench_api._SWEEPS["s1"].completed = True
    assert _put("benchmark", False).status_code == 200


def test_el_listado_dice_por_que_un_modulo_esta_ocupado():
    bench_api._ACTIVE.add("run-en-curso")
    por_id = {m["id"]: m for m in client.get("/api/modules").json()}
    assert por_id["benchmark"]["busy"]
    assert por_id["history"]["busy"] is None


# --- MCP: las tools son peticiones a rutas de otros módulos -------------------------------


def test_la_cabecera_de_mcp_server_es_la_que_espera_la_guarda():
    assert mcp_server._CLIENT_HEADERS == {registry.CLIENT_HEADER: "mcp"}


def test_con_mcp_apagado_sus_tools_no_pasan_aunque_la_ruta_sea_de_otro_modulo():
    cabecera = dict(mcp_server._CLIENT_HEADERS)
    assert client.get("/api/modules", headers=cabecera).status_code == 200

    _put("mcp", False)
    cortada = client.get("/api/modules", headers=cabecera)
    assert cortada.status_code == 503
    assert cortada.json()["module"] == "mcp"
    # La app (sin cabecera) sigue usando la misma ruta, y Serve sigue encendido.
    assert client.get("/api/modules").status_code == 200
    assert client.get("/api/serve/status").status_code == 200


# --- Lookspan: módulo sin rutas, se respeta en el punto de uso ----------------------------


def _runner_falso() -> SimpleNamespace:
    async def run():
        return None

    async def _emit(_evt):
        return None

    return SimpleNamespace(
        run_id="run-falsa",
        req=SimpleNamespace(engine="motor-de-test", model="m", quant="Q4_K_M", engine_opts={}),
        queue=asyncio.Queue(),
        cancelled=asyncio.Event(),
        outcome="done",
        error="",
        emit=_emit,
        results=[],
        resolved_opts={},
        run=run,
    )


def test_lookspan_apagado_no_exporta(monkeypatch):
    exportadas: list[str] = []

    async def _export(run_id, *args, **kwargs):
        exportadas.append(run_id)

    monkeypatch.setattr(bench_api.lookspan, "export_run", _export)

    asyncio.run(bench_api._run_and_persist(_runner_falso()))
    assert exportadas == ["run-falsa"], "con el módulo encendido tiene que exportar"

    _put("lookspan", False)
    asyncio.run(bench_api._run_and_persist(_runner_falso()))
    assert exportadas == ["run-falsa"], "con el módulo apagado no debe exportar"
    assert not bench_api._ACTIVE, "la run tiene que dejar de contar como activa al acabar"


# --- Huecos que destapó el mutation testing: cada test lleva el mutante que mata ---


# M05, M06
def test_la_tabla_fija_que_es_base_y_quien_requiere_a_quien():
    assert {m.id for m in registry.MODULES if m.core} == {"system", "catalog", "engines"}
    assert {m.id: m.requires for m in registry.MODULES if m.requires} == {
        "mcp": ("serve",),
        "lookspan": ("benchmark",),
    }


# M05
def test_apagar_benchmark_arrastra_a_lookspan():
    r = _put("benchmark", False)
    assert sorted(r.json()["changed"]) == ["benchmark", "lookspan"]
    assert state.is_enabled("lookspan") is False


# M07, M10
@pytest.mark.parametrize(
    ("fase", "codigo"),
    [("downloading", 409), ("starting", 409), ("ready", 409), ("idle", 200), ("error", 200)],
)
def test_un_modelo_servido_impide_apagar_serve(monkeypatch, fase, codigo):
    gestor = SimpleNamespace(status_dict=lambda: {"phase": fase})
    monkeypatch.setattr(registry.serve_core, "get_manager", lambda: gestor)
    r = _put("serve", False)
    assert r.status_code == codigo
    assert state.is_enabled("serve") is (codigo != 200)
    assert state.is_enabled("mcp") is (codigo != 200)


# M09, M51
def test_una_medida_de_calidad_a_medias_impide_apagar_quality(monkeypatch):
    tarea = SimpleNamespace(done=lambda: False)
    monkeypatch.setitem(quality_api._TAREAS, "job-de-test", tarea)
    assert _put("quality", False).status_code == 409
    assert state.is_enabled("quality")
    tarea.done = lambda: True
    assert _put("quality", False).status_code == 200


# M27
def test_un_dependiente_ocupado_impide_apagar_al_que_requiere(monkeypatch):
    ocupado = replace(registry.get("lookspan"), busy=lambda: "exporting")
    monkeypatch.setitem(registry._BY_ID, "lookspan", ocupado)
    r = _put("benchmark", False)
    assert r.status_code == 409
    assert "lookspan" in r.json()["detail"]
    assert state.is_enabled("benchmark")


# M28, M29
def test_el_arrastre_es_transitivo(monkeypatch):
    a = registry.Module(id="a", title="A", description="")
    b = registry.Module(id="b", title="B", description="", requires=("a",))
    c = registry.Module(id="c", title="C", description="", requires=("b",))
    monkeypatch.setattr(registry, "MODULES", (a, b, c))
    monkeypatch.setattr(registry, "_BY_ID", {m.id: m for m in (a, b, c)})
    assert sorted(state.set_enabled("a", False)) == ["a", "b", "c"]
    assert sorted(state.set_enabled("c", True)) == ["a", "b", "c"]


# M11
def test_sin_tabla_todo_encendido_y_el_vacio_no_se_cachea():
    with db._engine.begin() as conn:
        conn.execute(text("ALTER TABLE module_state RENAME TO module_state_aparcada"))
    try:
        state.reset_cache()
        assert state.is_enabled("history") is True
        assert client.get("/api/history").status_code == 200
    finally:
        with db._engine.begin() as conn:
            conn.execute(text("ALTER TABLE module_state_aparcada RENAME TO module_state"))
    with db._engine.begin() as conn:
        conn.execute(text("INSERT INTO module_state (id, enabled) VALUES ('history', 0)"))
    assert state.is_enabled("history") is False, "el vacio se quedo cacheado"


# M13, M15
def test_filas_escritas_por_fuera_no_apagan_un_base_ni_dejan_mcp_sin_serve():
    with db._engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO module_state (id, enabled) "
                "VALUES ('system', 0), ('serve', 0), ('mcp', 1)"
            )
        )
    state.reset_cache()
    assert state.is_enabled("system") is True
    assert client.get("/api/modules").status_code == 200
    assert state.is_enabled("mcp") is False
    assert client.get("/mcp/").status_code == 503


# M30
def test_encender_un_base_no_escribe_fila():
    assert _put("system", True).json()["changed"] == []
    with db._engine.begin() as conn:
        assert conn.execute(text("SELECT count(*) FROM module_state")).scalar() == 0


# M20, M31, M36
def test_a_un_modulo_ya_apagado_no_se_le_pregunta_si_esta_ocupado():
    assert _put("benchmark", False).status_code == 200
    bench_api._ACTIVE.add("resto")
    assert _put("benchmark", False).status_code == 200
    por_id = {m["id"]: m for m in client.get("/api/modules").json()}
    assert por_id["benchmark"]["enabled"] is False
    assert por_id["benchmark"]["busy"] is None


# M34, M35, M36
def test_el_put_devuelve_la_lista_con_estado_y_dependencias():
    r = _put("serve", False)
    por_id = {m["id"]: m for m in r.json()["modules"]}
    assert set(por_id) == {m.id for m in registry.MODULES}
    assert por_id["serve"]["enabled"] is False
    assert por_id["mcp"]["enabled"] is False
    assert por_id["history"]["enabled"] is True
    assert por_id["serve"]["required_by"] == ["mcp"]
    assert por_id["mcp"]["requires"] == ["serve"]
    assert por_id["system"]["core"] is True


# M38 (y fija que el 503 es legible por el frontend: lleva CORS)
def test_la_guarda_corta_cualquier_metodo_y_el_503_lleva_cors():
    _put("history", False)
    assert client.post("/api/history/lo-que-sea", json={}).status_code == 503
    assert client.delete("/api/history/lo-que-sea").status_code == 503
    origen = {"origin": "http://localhost:5173"}
    cortada = client.get("/api/history", headers=origen)
    assert cortada.status_code == 503
    assert cortada.headers["access-control-allow-origin"] == "http://localhost:5173"
    pre = client.options("/api/history", headers={**origen, "access-control-request-method": "GET"})
    assert pre.status_code == 200


# M38, M54
def test_con_mcp_apagado_la_cabecera_corta_cualquier_ruta_y_metodo():
    cabecera = dict(mcp_server._CLIENT_HEADERS)
    _put("mcp", False)
    assert client.get("/api/models", headers=cabecera).status_code == 503
    assert client.get("/api/health", headers=cabecera).status_code == 503
    r = client.put("/api/modules/mcp", json={"enabled": True}, headers=cabecera)
    assert r.status_code == 503
    assert state.is_enabled("mcp") is False


# M52, M53
def test_las_llamadas_de_mcp_server_llevan_la_cabecera(monkeypatch):
    vistas: list[tuple[str, str | None]] = []

    def responde(request: httpx.Request) -> httpx.Response:
        vistas.append((request.method, request.headers.get(registry.CLIENT_HEADER)))
        return httpx.Response(200, json={})

    cliente_real = httpx.AsyncClient
    monkeypatch.setattr(
        mcp_server.httpx,
        "AsyncClient",
        lambda **kw: cliente_real(transport=httpx.MockTransport(responde), **kw),
    )
    asyncio.run(mcp_server._get("/api/models"))
    asyncio.run(mcp_server._post("/api/serve/unload"))
    assert vistas == [("GET", "mcp"), ("POST", "mcp")]


# M44, M46
def test_una_run_cuenta_mientras_corre_y_se_suelta_aunque_reviente():
    visto: list[str | None] = []
    runner = _runner_falso()

    async def run():
        visto.append(bench_api.active_work())

    runner.run = run
    asyncio.run(bench_api._run_and_persist(runner))
    assert visto and visto[0], "mientras corre tiene que contar como ocupado"
    assert not bench_api._ACTIVE

    async def revienta():
        raise RuntimeError("boom")

    runner.run = revienta
    with pytest.raises(RuntimeError):
        asyncio.run(bench_api._run_and_persist(runner))
    assert not bench_api._ACTIVE, "una run que revienta no puede dejar el modulo ocupado"


# DEFECTO (falla en el codigo actual): un barrido que revienta deja busy pegado
def test_un_barrido_que_revienta_no_deja_el_modulo_ocupado_para_siempre(monkeypatch):
    async def revienta(runner):
        raise RuntimeError("commit fallido")

    monkeypatch.setattr(bench_api, "_run_and_persist", revienta)
    monkeypatch.setattr(
        bench_api, "detect_hardware", lambda: SimpleNamespace(model_dump_json=lambda: "{}")
    )
    lanzadas: list[str] = []

    async def lanzar():
        req = bench_api.SweepRequest(
            base=bench_api.BenchmarkRequest(engine="llamacpp", model="x", quant="Q4_K_M"),
            quants=["Q4_K_M"],
        )
        r = await bench_api.start_sweep(req)
        await asyncio.sleep(0.05)
        lanzadas.extend(ref.run_id for ref in bench_api._SWEEPS[r.sweep_id].runs)

    try:
        asyncio.run(lanzar())
        assert bench_api.active_work() is None
        assert _put("benchmark", False).status_code == 200
    finally:
        with db._engine.begin() as conn:
            for run_id in lanzadas:
                conn.execute(text("DELETE FROM benchmark_runs WHERE id = :i"), {"i": run_id})


# M39
def test_un_options_sin_cors_a_un_modulo_apagado_no_es_503():
    _put("history", False)
    assert client.options("/api/history").status_code == 405
