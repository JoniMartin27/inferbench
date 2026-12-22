"""Descargas de modelos: cortes de red, cancelación e integridad.

El servidor falso imita lo medido contra Hugging Face: huggingface.co redirige al CDN dando
el sha256 en `x-linked-etag`, y el CDN responde 206 aunque el `If-Range` no case.
"""

import asyncio
import hashlib
import json

import httpx
import pytest

from core import model_manager as mm
from core import ollama_manager

URL = "https://huggingface.co/o/r/resolve/main/m.gguf"
DATOS = bytes(range(256)) * 40  # 10240 bytes
OTROS = bytes(reversed(DATOS))
_AsyncClient = httpx.AsyncClient  # el de verdad: un test puede cambiar de servidor a mitad


class _Cuerpo(httpx.AsyncByteStream):
    def __init__(self, datos: bytes, final: str) -> None:
        self.datos, self.final = datos, final

    async def __aiter__(self):
        for i in range(0, len(self.datos), 1000):
            yield self.datos[i : i + 1000]
            await asyncio.sleep(0)
        if self.final == "corte":
            raise httpx.ReadError("connection reset")
        if self.final == "cuelga":
            await asyncio.sleep(3600)


class HF:
    """`plan`: qué hace cada GET. ("corte"|"cuelga", n) sirve n bytes y falla; None sirve todo."""

    def __init__(self, datos=DATOS, etag='"v1"', con_sha=True, plan=(), con_range=True):
        self.datos, self.etag, self.con_sha = datos, etag, con_sha
        self.plan, self.con_range = list(plan), con_range
        self.fallos_head = 0
        self.sha = hashlib.sha256(datos).hexdigest()
        self.gets: list[httpx.Headers] = []
        self.heads = 0
        self.timeouts: dict = {}

    def __call__(self, req: httpx.Request) -> httpx.Response:
        if req.url.host == "huggingface.co":
            if req.method == "HEAD":
                self.heads += 1
                if self.fallos_head:
                    self.fallos_head -= 1
                    raise httpx.ConnectError("offline")
            cab = {"location": "https://cdn.hf.co/m"}
            if self.con_sha:
                cab["x-linked-etag"] = f'"{self.sha}"'
            return httpx.Response(302, headers=cab)
        self.timeouts = req.extensions["timeout"]
        cab = {"etag": self.etag, "accept-ranges": "bytes"}
        if req.method == "HEAD":
            return httpx.Response(200, headers={**cab, "content-length": str(len(self.datos))})
        self.gets.append(req.headers)
        desde, estado = 0, 200
        if self.con_range and "range" in req.headers:
            desde, estado = int(req.headers["range"][6:-1]), 206
            cab["content-range"] = f"bytes {desde}-{len(self.datos) - 1}/{len(self.datos)}"
        resto = self.datos[desde:]
        cab["content-length"] = str(len(resto))
        paso = self.plan.pop(0) if self.plan else None
        if callable(paso):
            paso = paso()
        final, n = paso or ("", len(resto))
        return httpx.Response(estado, headers=cab, stream=_Cuerpo(resto[:n], final))


def _con_transporte(monkeypatch, handler) -> None:
    def cliente(*args, **kwargs):
        return _AsyncClient(*args, **{**kwargs, "transport": httpx.MockTransport(handler)})

    monkeypatch.setattr(httpx, "AsyncClient", cliente)


@pytest.fixture
def usar(monkeypatch):
    monkeypatch.setattr(mm, "_DL_BACKOFF_BASE", 0)

    def _usar(hf: HF) -> HF:
        _con_transporte(monkeypatch, hf)
        return hf

    return _usar


@pytest.fixture
def destino(tmp_path):
    return tmp_path / "repo" / "m.gguf"


def _part(destino, datos: bytes, meta: mm._RemoteFile | None = None):
    destino.parent.mkdir(parents=True, exist_ok=True)
    part = destino.with_name("m.gguf.part")
    part.write_bytes(datos)
    if meta:
        mm._write_part_meta(part, meta)
    return part


async def _bajar(destino, **kw):
    return await asyncio.wait_for(mm._download_resilient(URL, destino, label="m", **kw), 10)


def _restos(destino) -> list[str]:
    return sorted(p.name for p in destino.parent.iterdir())


# --- Cortes de red -----------------------------------------------------------


async def test_los_intentos_se_reinician_si_hay_avance(usar, destino):
    # Muchos más cortes que intentos permitidos, pero cada uno baja 500 bytes.
    cortes = mm._MAX_DL_RETRIES * 2
    hf = usar(HF(plan=[("corte", 500)] * cortes))
    await _bajar(destino)
    assert destino.read_bytes() == DATOS
    assert len(hf.gets) == cortes + 1
    assert _restos(destino) == ["m.gguf"]


async def test_al_agotar_los_intentos_se_conserva_el_part(usar, destino):
    usar(HF(plan=[("corte", 3000)] + [("corte", 0)] * 50))
    with pytest.raises(RuntimeError, match="Could not download m after"):
        await _bajar(destino)
    assert destino.with_name("m.gguf.part").read_bytes() == DATOS[:3000]
    # Y la siguiente descarga continúa donde se quedó.
    hf = usar(HF())
    await _bajar(destino)
    assert hf.gets[0]["range"] == "bytes=3000-"
    assert hf.gets[0]["if-range"] == '"v1"'
    assert destino.read_bytes() == DATOS


async def test_un_servidor_que_ignora_range_y_corta_siempre_no_reintenta_sin_fin(usar, destino):
    hf = usar(HF(plan=[("corte", 3000)] * 100, con_range=False))
    with pytest.raises(RuntimeError, match="Could not download"):
        await _bajar(destino)
    assert len(hf.gets) <= mm._MAX_DL_RETRIES + 1


async def test_el_head_inicial_tambien_reintenta(usar, destino):
    hf = usar(HF())
    hf.fallos_head = 3
    await _bajar(destino)
    assert hf.heads == 4
    assert destino.read_bytes() == DATOS


async def test_backoff_exponencial_con_tope(monkeypatch):
    esperas = []

    async def dormir(s):
        esperas.append(s)

    monkeypatch.setattr(mm.asyncio, "sleep", dormir)
    r = mm._Retries("m", None, {})
    with pytest.raises(RuntimeError, match="ReadTimeout"):
        while True:
            await r.wait(httpx.ReadTimeout(""))
    assert esperas == [1.5, 3, 6, 12, 24, 48, 60]


async def test_un_part_completo_se_renombra_sin_volver_a_bajarlo(usar, destino):
    hf = usar(HF())
    _part(destino, DATOS)
    await _bajar(destino)
    assert hf.gets == []
    assert destino.read_bytes() == DATOS


async def test_un_404_no_se_reintenta(usar, destino):
    peticiones = []

    def no_existe(req):
        peticiones.append(req)
        return httpx.Response(404)

    usar(no_existe)
    with pytest.raises(RuntimeError, match="nope"):
        await _bajar(destino, not_found_msg="nope")
    assert len(peticiones) == 1


# --- Descargas atascadas -----------------------------------------------------


async def test_hay_timeout_de_lectura(usar, destino):
    hf = usar(HF())
    await _bajar(destino)
    assert hf.timeouts["read"] == 60


async def test_cancelar_corta_una_descarga_atascada_y_conserva_el_part(usar, destino):
    cancelar = asyncio.Event()

    def colgar():
        asyncio.get_running_loop().call_later(0.1, cancelar.set)
        return ("cuelga", 2000)

    usar(HF(plan=[colgar]))
    with pytest.raises(asyncio.CancelledError, match="cancelled by the user"):
        await _bajar(destino, cancel_event=cancelar)
    assert destino.with_name("m.gguf.part").read_bytes() == DATOS[:2000]
    # El lock y el fichero quedan libres: se puede reanudar enseguida.
    usar(HF())
    await _bajar(destino)
    assert destino.read_bytes() == DATOS


async def test_cancelar_corta_un_pull_de_ollama_sin_eventos(monkeypatch):
    cancelar = asyncio.Event()

    def handler(req):
        asyncio.get_running_loop().call_later(0.1, cancelar.set)
        assert req.extensions["timeout"]["read"] is None  # puede callar minutos
        return httpx.Response(200, stream=_Cuerpo(b'{"status": "pulling"}\n', "cuelga"))

    _con_transporte(monkeypatch, handler)
    with pytest.raises(asyncio.CancelledError, match="Pull of x cancelled"):
        await asyncio.wait_for(ollama_manager.pull_model("x", cancel_event=cancelar), 5)


# --- Integridad --------------------------------------------------------------


async def test_dos_descargas_del_mismo_destino_no_se_pisan(usar, destino):
    hf = usar(HF())
    await asyncio.gather(*(_bajar(destino) for _ in range(3)))
    assert len(hf.gets) == 1
    assert destino.read_bytes() == DATOS


def test_el_lock_sirve_en_varios_event_loops(tmp_path):
    async def disputar():
        async def uno():
            async with mm.path_lock(tmp_path / "x"):
                await asyncio.sleep(0)

        await asyncio.gather(uno(), uno(), uno())

    asyncio.run(disputar())
    asyncio.run(disputar())


@pytest.mark.parametrize("con_sha", [True, False])
async def test_si_el_remoto_cambio_se_empieza_de_cero(usar, destino, con_sha):
    viejo_sha = hashlib.sha256(OTROS).hexdigest() if con_sha else None
    _part(destino, OTROS[:4000], mm._RemoteFile(len(OTROS), '"v0"', viejo_sha))
    hf = usar(HF(con_sha=con_sha))
    await _bajar(destino)
    assert "range" not in hf.gets[0]
    assert destino.read_bytes() == DATOS


async def test_si_cambia_a_mitad_de_la_descarga_tambien(usar, destino):
    hf = HF(con_sha=False)

    def cambiar():
        hf.datos, hf.etag = OTROS, '"v2"'
        return ("corte", 4000)  # estos bytes aún son de la versión anterior

    hf.plan = [cambiar]
    usar(hf)
    await _bajar(destino)
    assert destino.read_bytes() == OTROS


async def test_un_part_antiguo_sin_identidad_solo_se_aprovecha_si_hay_sha(usar, destino):
    _part(destino, DATOS[:4000])
    hf = usar(HF())
    await _bajar(destino)
    assert hf.gets[0]["range"] == "bytes=4000-"
    destino.unlink()

    _part(destino, OTROS[:4000])
    hf = usar(HF(con_sha=False))
    await _bajar(destino)
    assert "range" not in hf.gets[0]
    assert destino.read_bytes() == DATOS


async def test_sha256_que_no_casa_borra_y_da_error(usar, destino):
    hf = HF()
    hf.sha = "0" * 64
    usar(hf)
    with pytest.raises(RuntimeError, match="SHA-256 checksum mismatch for m.gguf"):
        await _bajar(destino)
    assert _restos(destino) == []


async def test_un_part_mas_grande_que_el_remoto_no_se_da_por_bueno(usar, destino):
    _part(destino, DATOS + b"x", mm._RemoteFile(len(DATOS), '"v1"', None))
    usar(HF(con_sha=False))
    await _bajar(destino)
    assert destino.read_bytes() == DATOS


async def test_una_respuesta_corta_sin_error_no_se_da_por_completa(usar, destino):
    # El servidor cierra "bien" pero le faltan bytes: tiene que seguir, no renombrar.
    hf = usar(HF(con_sha=False, plan=[("", 5000)]))
    await _bajar(destino)
    assert len(hf.gets) == 2
    assert destino.read_bytes() == DATOS


async def test_la_identidad_se_guarda_junto_al_part(usar, destino):
    usar(HF(plan=[("corte", 1000)] + [("corte", 0)] * 50))
    with pytest.raises(RuntimeError):
        await _bajar(destino)
    meta = json.loads(destino.with_name("m.gguf.part.meta").read_text("utf-8"))
    assert meta["etag"] == '"v1"'
    assert meta["sha256"] == hashlib.sha256(DATOS).hexdigest()
