"""Medir calidad y listar modelos sin perder trabajo ni dejar procesos sueltos."""

from __future__ import annotations

import asyncio
import struct
import sys
import threading
from pathlib import Path

import api.quality as api_quality
import psutil
import pytest
from core import gguf_reader, local_models, perplexity as ppl

# --- 6. Metadata GGUF por capa ---------------------------------------------------------

_U32, _I32, _F32, _STR, _ARR = 4, 5, 6, 8, 9
_FORMATO = {_U32: "<I", _I32: "<i", _F32: "<f"}


def _cadena(s: str) -> bytes:
    b = s.encode()
    return struct.pack("<Q", len(b)) + b


def _escalar(tipo: int, v) -> bytes:
    return _cadena(v) if tipo == _STR else struct.pack(_FORMATO[tipo], v)


def _gguf(ruta: Path, campos: dict) -> Path:
    """GGUF mínimo. Cada campo es `(tipo, valor)`; si el valor es una lista, va como array."""
    out = struct.pack("<IIQQ", gguf_reader.GGUF_MAGIC, 3, 0, len(campos))
    for clave, (tipo, valor) in campos.items():
        out += _cadena(clave)
        if isinstance(valor, list):
            out += struct.pack("<IIQ", _ARR, tipo, len(valor))
            out += b"".join(_escalar(tipo, v) for v in valor)
        else:
            out += struct.pack("<I", tipo) + _escalar(tipo, valor)
    ruta.write_bytes(out)
    return ruta


def _hibrido(**cambios) -> dict:
    campos = {
        "general.architecture": (_STR, "hib"),
        "hib.block_count": (_U32, 4),
        "hib.embedding_length": (_U32, 1024),
        "hib.feed_forward_length": (_U32, [2048, 2048, 4096, 4096]),
        "hib.attention.head_count": (_U32, 16),
        "hib.attention.head_count_kv": (_I32, [0, 0, 4, 1]),
        "hib.context_length": (_U32, 8192),
        "tokenizer.ggml.tokens": (_STR, ["a", "b", "c"]),
    }
    return {**campos, **cambios}


def test_head_count_kv_por_capa_es_la_media_hacia_arriba(tmp_path):
    meta = gguf_reader.read_gguf_metadata(_gguf(tmp_path / "m-Q4_K_M.gguf", _hibrido()))
    s = gguf_reader.summarize(meta)
    assert s["n_head_kv"] == 2  # (0+0+4+1)/4 = 1,25
    assert s["head_dim"] == 64
    assert gguf_reader.estimate_param_count(meta) > 0
    # El vocabulario se sigue resumiendo por su longitud.
    assert meta["tokenizer.ggml.tokens"] == "<array[3]>"


def test_un_array_que_no_es_de_enteros_da_none(tmp_path):
    campos = _hibrido(**{"hib.attention.head_count_kv": (_F32, [1.5, 2.5])})
    meta = gguf_reader.read_gguf_metadata(_gguf(tmp_path / "m.gguf", campos))
    assert gguf_reader.summarize(meta)["n_head_kv"] is None


def test_un_array_numerico_enorme_no_se_guarda(tmp_path):
    campos = _hibrido(**{"tokenizer.ggml.scores": (_F32, [0.0] * 5000)})
    meta = gguf_reader.read_gguf_metadata(_gguf(tmp_path / "m.gguf", campos))
    assert meta["tokenizer.ggml.scores"] == "<array[5000]>"


def test_otros_campos_por_capa_no_rompen_el_listado(tmp_path, monkeypatch):
    modelos = tmp_path / "modelos"
    modelos.mkdir()
    campos = _hibrido(**{"hib.attention.head_count": (_U32, [16, 16, 8, 8])})
    _gguf(modelos / "hib-Q4_K_M.gguf", campos)
    monkeypatch.setattr(local_models, "all_search_dirs", lambda: [modelos])
    monkeypatch.setattr(local_models, "_state_dir", lambda: tmp_path)
    monkeypatch.setattr(local_models, "_meta_cache", {})

    (m,) = local_models.discover()
    assert m.error is None
    # Reválida como al servirlo por la API: un texto en un campo entero reventaba ahí.
    validado = local_models.LocalModel.model_validate(m.model_dump())
    assert (validado.n_head, validado.n_head_kv) == (12, 2)


# --- 9. Carpetas que aparecen después de arrancar --------------------------------------


def test_la_carpeta_creada_por_la_primera_descarga_se_ve_sin_reiniciar(tmp_path, monkeypatch):
    monkeypatch.setattr(local_models.Path, "home", lambda: tmp_path)
    monkeypatch.setenv("APPDATA", str(tmp_path / "roaming"))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "local"))
    previas = list(local_models.KNOWN_DIRS)
    try:
        assert local_models.discover(read_metadata=False) == []

        nueva = tmp_path / ".inferbench" / "models" / "repo"
        nueva.mkdir(parents=True)
        (nueva / "a-Q4_K_M.gguf").write_bytes(b"x")

        assert [m.filename for m in local_models.discover(read_metadata=False)] == ["a-Q4_K_M.gguf"]
    finally:
        local_models.KNOWN_DIRS[:] = previas


# --- 7. llama-perplexity ---------------------------------------------------------------


async def test_cancelar_mata_el_proceso():
    pid: list[int] = []
    codigo = "import os,time; print(f'[{os.getpid()}]', flush=True); time.sleep(60)"
    # El progreso (`[n]`) se aprovecha para saber el pid y que ya está corriendo.
    tarea = asyncio.create_task(ppl._ejecutar([sys.executable, "-c", codigo], pid.append))
    for _ in range(200):
        if pid:
            break
        await asyncio.sleep(0.05)
    assert pid and psutil.pid_exists(pid[0])
    proceso = psutil.Process(pid[0])
    try:
        tarea.cancel()
        with pytest.raises(asyncio.CancelledError):
            await tarea
        proceso.wait(timeout=5)  # TimeoutExpired si sigue vivo
    finally:
        if proceso.is_running():
            proceso.kill()


@pytest.fixture
def referencia(tmp_path, monkeypatch):
    """Modelo y corpus de mentira, y un `_ejecutar` que escribe logits y cuenta llamadas."""
    modelo = tmp_path / "m-Q8_0.gguf"
    modelo.write_bytes(b"pesos")
    corpus = tmp_path / "corpus.txt"
    corpus.write_text("hola", encoding="utf-8")
    dir_logits = tmp_path / "kld"
    dir_logits.mkdir()
    monkeypatch.setattr(ppl, "_dir_logits", lambda: dir_logits)
    monkeypatch.setattr(ppl, "binario", lambda: tmp_path / "llama-perplexity")

    estado = {"llamadas": 0, "codigo": 0, "cancelar": False}

    async def falso(args, al_avanzar=None):
        estado["llamadas"] += 1
        destino = Path(args[args.index("--kl-divergence-base") + 1])
        destino.write_bytes(b"logits" * 10)
        if estado["cancelar"]:
            raise asyncio.CancelledError
        if estado["codigo"]:
            return estado["codigo"], "error: out of memory"
        return 0, "[1]2.0,[2]2.5,\nFinal estimate: PPL = 2.5000 +/- 0.1"

    monkeypatch.setattr(ppl, "_ejecutar", falso)

    async def medir(**kw):
        return await ppl.medir_referencia(modelo, corpus=corpus, **kw)

    return estado, medir, modelo, dir_logits


async def test_los_logits_cacheados_se_reutilizan(referencia):
    estado, medir, modelo, _ = referencia
    base, primera = await medir()
    avances: list[int] = []
    otra_base, segunda = await medir(al_avanzar=avances.append)

    assert estado["llamadas"] == 1
    assert (otra_base, segunda) == (base, primera)
    assert segunda.ppl == 2.5 and segunda.es_referencia
    assert avances == [2]

    await medir(ctx=1024)  # otros parámetros: otros logits
    assert estado["llamadas"] == 2
    modelo.write_bytes(b"PESOS NUEVOS")
    await medir()
    assert estado["llamadas"] == 3


async def test_unos_logits_a_medias_no_cuentan(referencia):
    estado, medir, _, _ = referencia
    base, _ = await medir()
    base.write_bytes(base.read_bytes()[:-1])
    await medir()
    assert estado["llamadas"] == 2

    ppl._ficha_logits(base).unlink()  # los que dejaban las versiones anteriores
    await medir()
    assert estado["llamadas"] == 3


@pytest.mark.parametrize("modo", ["fallo", "cancelacion"])
async def test_una_referencia_fallida_no_deja_logits(referencia, modo):
    estado, medir, _, dir_logits = referencia
    if modo == "fallo":
        estado["codigo"] = 1
        _, medida = await medir()
        assert "out of memory" in medida.error
    else:
        estado["cancelar"] = True
        with pytest.raises(asyncio.CancelledError):
            await medir()
    assert list(dir_logits.iterdir()) == []


# --- 8 y 10. /api/quality ---------------------------------------------------------------


def _comparativa(error_ref: str | None, error_cand: str | None) -> ppl.ComparativaCuant:
    medidas = [ppl.MedidaCuant(quant="Q8_0", es_referencia=True, error=error_ref)]
    if not error_ref:
        medidas.append(ppl.MedidaCuant(quant="Q4_K_M", same_top_pct=90.0, error=error_cand))
    return ppl.ComparativaCuant(modelo="m", referencia="Q8_0", medidas=medidas)


@pytest.mark.parametrize(
    ("error_ref", "error_cand", "se_guarda"),
    [(None, None, True), ("OOM", None, False), (None, "OOM", False)],
)
async def test_una_medida_fallida_no_pisa_la_buena(
    monkeypatch, tmp_path, error_ref, error_cand, se_guarda
):
    monkeypatch.setattr(ppl, "_dir_datos", lambda: tmp_path)
    ppl.guardar_resultado({"modelo": "m", "medidas": ["la buena"]})

    async def comparar(*_a, **_k):
        return _comparativa(error_ref, error_cand)

    monkeypatch.setattr(ppl, "comparar_quants", comparar)
    monkeypatch.setattr(ppl, "instalado", lambda: True)
    falsos = {
        q: local_models.LocalModel(path=f"m-{q}.gguf", filename=f"m-{q}.gguf", dir=".", size_gb=1)
        for q in ("Q8_0", "Q4_K_M")
    }
    monkeypatch.setattr(api_quality, "_agrupar_por_modelo", lambda: {"m": falsos})

    r = await api_quality.medir(api_quality.PeticionMedida(modelo="m"))
    await api_quality._TAREAS.pop(r["job_id"])
    api_quality._TRABAJOS.pop(r["job_id"])

    (guardado,) = ppl.cargar_resultados()
    assert (guardado["medidas"] != ["la buena"]) is se_guarda


async def test_candidates_recorre_el_disco_en_un_hilo(monkeypatch):
    hilos: list[int] = []

    def agrupar():
        hilos.append(threading.get_ident())
        return {}

    monkeypatch.setattr(api_quality, "_agrupar_por_modelo", agrupar)
    monkeypatch.setattr(api_quality, "cargar_resultados", lambda: [])
    assert await api_quality.candidatos() == []
    assert hilos and hilos[0] != threading.get_ident()
