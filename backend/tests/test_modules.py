"""Registro de módulos y panel de control (`modules/`, `api/modules.py`, guarda de `main.py`).

Todo corre contra la BD del arnés (ver conftest.py): la tabla `module_state` vive en el
mismo SQLite, así que estos tests no pueden leer ni escribir lo que el usuario tenga
apagado en su máquina. La fixture `_modulos_limpios` deja la tabla vacía antes y después de
cada test: la BD del arnés es una sola por sesión y un módulo apagado que se quedase así
tumbaría los tests de otros ficheros con un 503.
"""

from __future__ import annotations

import asyncio
import importlib
import tomllib
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

import api.benchmark as bench_api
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
    for ruta in app.routes:
        if ruta.path in propias_de_fastapi:
            continue
        assert registry.module_for_path(ruta.path) is not None, f"ruta sin módulo: {ruta.path}"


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

    return SimpleNamespace(
        run_id="run-falsa",
        req=SimpleNamespace(engine="motor-de-test", model="m", quant="Q4_K_M", engine_opts={}),
        queue=asyncio.Queue(),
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
