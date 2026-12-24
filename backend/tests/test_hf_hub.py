"""Modelos de todo Hugging Face: qué se lee de un repositorio y cómo se usa después."""

from __future__ import annotations

import asyncio
import struct
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

import db
from core import binary_manager, compat, gguf_reader, hf_hub, hf_store, model_manager, optimizer
from core.hardware import CPUInfo, HardwareInfo
from core.models_catalog import all_models, get_model, load_models

GB = 1024**3


# --- Un GGUF mínimo y un Hugging Face de mentira ------------------------------------------------


def _texto(s: str) -> bytes:
    b = s.encode()
    return struct.pack("<Q", len(b)) + b


def _gguf(meta: dict, tensores: dict[str, tuple[int, ...]]) -> bytes:
    out = struct.pack("<IIQQ", 0x46554747, 3, len(tensores), len(meta))
    for k, v in meta.items():
        out += _texto(k)
        out += struct.pack("<I", 8) + _texto(v) if isinstance(v, str) else struct.pack("<II", 4, v)
    for nombre, dims in tensores.items():
        out += _texto(nombre) + struct.pack(f"<I{len(dims)}Q", len(dims), *dims)
        out += struct.pack("<IQ", 0, 0)
    return out


def _cabecera(arch: str = "llama", **extra) -> bytes:
    meta = {
        "general.architecture": arch,
        "general.type": "model",
        f"{arch}.block_count": 32,
        f"{arch}.context_length": 32768,
        f"{arch}.embedding_length": 4096,
        f"{arch}.attention.head_count": 32,
        f"{arch}.attention.head_count_kv": 8,
        "tokenizer.chat_template": "x",
        **extra,
    }
    return _gguf(meta, {"token_embd.weight": (4096, 128000), "blk.0.w": (7_000_000_000,)})


@pytest.fixture
def hub(monkeypatch):
    """`hub(repo, ficheros, cabecera)` publica un repositorio en un Hugging Face de mentira."""
    db.init_db()
    repos: dict[str, dict] = {}
    pedidas: list[httpx.Request] = []

    def responde(req: httpx.Request) -> httpx.Response:
        pedidas.append(req)
        ruta = req.url.path
        if ruta.startswith("/api/models/"):
            datos = repos.get(ruta.removeprefix("/api/models/"))
            if datos is None:
                return httpx.Response(401)
            return httpx.Response(datos.get("status", 200), json=datos["json"])
        repo = "/".join(ruta.split("/")[1:3])
        return httpx.Response(206, content=repos[repo]["cabecera"])

    monkeypatch.setattr(
        hf_hub, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(responde))
    )
    monkeypatch.setattr(binary_manager, "llamacpp_knows", lambda arch: True)

    def publica(repo: str, ficheros: dict[str, float], cabecera: bytes = b"", **json):
        repos[repo] = {
            "cabecera": cabecera or _cabecera(),
            "json": {
                "id": repo,
                "createdAt": "2026-11-02T10:00:00Z",
                "siblings": [{"rfilename": f, "size": int(gb * GB)} for f, gb in ficheros.items()],
                **json,
            },
        }

    publica.pedidas = pedidas
    yield publica
    for m in hf_store.all_models():
        hf_store.remove(m.id)


def _resuelve(repo: str):
    return asyncio.run(hf_hub.resolve(repo))


# --- Versiones a partir de los nombres -------------------------------------------------------------


def _v(*nombres: str) -> dict[str, list[str]]:
    return {v.quant: v.files for v in hf_hub.versions_of({n: 1 for n in nombres})}


@pytest.mark.parametrize(
    ("fichero", "quant"),
    [
        ("Llama-3.2-1B-Instruct-Q4_K_M.gguf", "Q4_K_M"),
        ("modelo.i1-IQ3_XXS.gguf", "IQ3_XXS"),
        ("qwen2.5-1.5b-instruct-q4_k_m.gguf", "Q4_K_M"),
        ("Qwen4-35B-A3B-UD-Q4_K_XL.gguf", "Q4_K_XL"),
        ("m-Q8_0.gguf", "Q8_0"),
        ("m.fp16.gguf", "F16"),
        ("m-BF16.gguf", "BF16"),
        ("UD-Q2_K/modelo-UD-Q2_K.gguf", "Q2_K"),
        ("m-IQ4_NL.gguf", "IQ4_NL"),
        ("gpt-oss-MXFP4.gguf", "MXFP4"),
    ],
)
def test_se_reconoce_la_version_en_el_nombre(fichero, quant):
    assert _v(fichero) == {quant: [fichero]}


def test_un_modelo_partido_cuenta_solo_si_estan_todos_los_trozos():
    trozos = [f"Q4_K_M/m-Q4_K_M-0000{i}-of-00003.gguf" for i in (1, 2, 3)]
    assert _v(*trozos) == {"Q4_K_M": trozos}
    assert _v(*trozos[:2]) == {}


def test_lo_que_acompana_al_modelo_no_es_una_version():
    assert list(
        _v(
            "m-Q4_K_M.gguf",
            "mmproj-m-F16.gguf",
            "m.mmproj-Q8_0.gguf",
            "dflash-m-Q8_0.gguf",
            "ngram/m-ngram-Q8_0.gguf",
            "lora/m-LoRA.gguf",
            "imatrix.gguf",
        )
    ) == ["Q4_K_M"]


def test_con_varios_modelos_en_el_repo_se_queda_con_el_que_mas_versiones_tiene():
    assert _v("v2-Q4_K_M.gguf", "v2-Q8_0.gguf", "v1/v1-Q4_K_M.gguf") == {
        "Q4_K_M": ["v2-Q4_K_M.gguf"],
        "Q8_0": ["v2-Q8_0.gguf"],
    }


@pytest.mark.parametrize(
    "ruta",
    [
        "../../../Startup/m-Q4_K_M.gguf",
        "/etc/m-Q4_K_M.gguf",
        "C:/x/m-Q4_K_M.gguf",
        "a\\..\\m-Q4_K_M.gguf",
        "a/./m-Q4_K_M.gguf",
        "a /m-Q4_K_M.gguf",
    ],
)
def test_un_nombre_que_saldria_de_la_carpeta_se_descarta(ruta):
    assert hf_hub.versions_of({ruta: 1}) == []


# --- Leer un repositorio -----------------------------------------------------------------------------


def test_un_repo_cualquiera_se_usa_como_uno_del_catalogo(hub):
    hub(
        "alguien/Mi-Modelo-7B-GGUF",
        {"mi-7b-Q8_0.gguf": 7.5, "mi-7b-Q4_K_M.gguf": 4.2, "mmproj-F16.gguf": 0.8},
        tags=["conversational", "base_model:quantized:alguien/Mi-Modelo-7B"],
        cardData={"license": "apache-2.0"},
    )
    m = _resuelve("alguien/Mi-Modelo-7B-GGUF")
    assert m.id == "hf:alguien--Mi-Modelo-7B-GGUF"
    assert hf_store.repo_of(m.id) == "alguien/Mi-Modelo-7B-GGUF"
    assert (m.name, m.source, m.arch, m.license) == ("Mi-Modelo-7B", "hf", "llama", "apache-2.0")
    assert m.params_b == pytest.approx(7.52, abs=0.01)
    assert (m.max_ctx, m.n_layer, m.released) == (32768, 32, "2026-11")
    assert m.hf_repo == "alguien/Mi-Modelo-7B"
    assert "vision" in m.tags and m.hf_gguf.mmproj == "mmproj-F16.gguf"
    # Se encuentra por su id, sale en la lista y no se cuela en las recomendaciones.
    assert get_model(m.id) == m
    assert m.id in {x.id for x in all_models()}
    assert m.id not in {x.id for x in load_models()}
    # El tamaño es el del fichero, no el de la fórmula.
    assert compat.get_model_size_gb(m, "Q4_K_M") == pytest.approx(4.2, abs=0.01)


def test_se_acepta_pegar_la_direccion_de_la_pagina(hub):
    hub("a/b", {"b-Q4_K_M.gguf": 1})
    assert _resuelve("https://huggingface.co/a/b/").hf_gguf.repo == "a/b"


def test_sobrevive_a_reiniciar_y_se_puede_quitar(hub):
    hub("a/b", {"b-Q4_K_M.gguf": 1})
    m = _resuelve("a/b")
    hf_store.reset_cache()
    assert get_model(m.id) == m
    assert hf_store.remove(m.id) is True
    assert get_model(m.id) is None
    assert hf_store.remove(m.id) is False


def test_un_ajuste_fino_no_se_presenta_como_el_modelo_original(hub):
    hub("a/b", {"b-Q4_K_M.gguf": 1}, tags=["base_model:finetune:Qwen/Qwen3-8B"])
    assert _resuelve("a/b").hf_repo is None


def test_moe_se_cuenta_por_sus_tensores(hub):
    meta = {"general.architecture": "m", "m.expert_count": 8, "m.expert_used_count": 2}
    tensores = {"a": 1000, "blk.0.ffn_down_exps.weight": 8000, "per_layer_token_embd.weight": 500}
    assert gguf_reader.active_params(meta, tensores) == 1000 + 2000


def test_un_fichero_que_no_dice_su_version_la_saca_de_la_cabecera(hub):
    hub("a/b", {"modelo.gguf": 2}, _cabecera(**{"general.file_type": 17}))
    assert list(_resuelve("a/b").hf_gguf.files) == ["Q5_K_M"]


@pytest.mark.parametrize(
    ("repo", "ficheros", "cabecera", "code"),
    [
        ("no valido", {}, b"", "badName"),
        ("a/../b", {}, b"", "badName"),
        ("a/b", {"model.safetensors": 1}, b"", "noGguf"),
        ("a/b", {"b-Q4_K_M-00001-of-00002.gguf": 1}, b"", "incomplete"),
        ("a/b", {"b.gguf": 1}, _cabecera(**{"general.type": "adapter"}), "notAModel"),
        ("a/b", {"b.gguf": 1}, _cabecera("bert"), "notChat"),
        ("a/b", {"b.gguf": 1}, b"<html>", "unreadable"),
    ],
)
def test_lo_que_no_sirve_se_dice_y_no_se_guarda(hub, repo, ficheros, cabecera, code):
    hub("a/b", ficheros, cabecera)
    with pytest.raises(hf_hub.HubError) as e:
        _resuelve(repo)
    assert e.value.code == code
    assert hf_store.all_models() == []


def test_una_cabecera_que_no_cabe_en_el_primer_rango_se_pide_mayor(hub, monkeypatch):
    monkeypatch.setattr(hf_hub, "_RANGES", (100, 10_000))
    hub("a/b", {"b-Q4_K_M.gguf": 1})
    assert _resuelve("a/b").n_layer == 32


# --- Arquitecturas que el motor instalado no conoce -------------------------------------------------


def _version(monkeypatch, instalada: int | None, publicada: int | None) -> None:
    async def ultima():
        return publicada

    monkeypatch.setattr(binary_manager, "llamacpp_knows", lambda arch: False)
    monkeypatch.setattr(binary_manager, "llamacpp_build", lambda: instalada)
    monkeypatch.setattr(binary_manager, "latest_llamacpp_build", ultima)


def test_arquitectura_nueva_pide_actualizar_el_motor(hub, monkeypatch):
    _version(monkeypatch, 9000, 9100)
    hub("a/b", {"b-Q4_K_M.gguf": 1})
    assert _resuelve("a/b").min_llamacpp == 9001


def test_arquitectura_que_ninguna_version_admite(hub, monkeypatch):
    _version(monkeypatch, 9100, 9100)
    hub("a/b", {"b-Q4_K_M.gguf": 1})
    with pytest.raises(hf_hub.HubError) as e:
        _resuelve("a/b")
    assert e.value.code == "unsupported"


def test_las_arquitecturas_se_leen_del_binario(tmp_path, monkeypatch):
    monkeypatch.setattr(binary_manager, "_llamacpp_dir", lambda: tmp_path)
    assert binary_manager.llamacpp_knows("llama") is None  # sin instalar no se sabe
    exe = tmp_path / binary_manager._exe_name()
    exe.write_bytes(b"MZ\0llama\0qwen3\0")
    assert binary_manager.llamacpp_knows("qwen3") is True
    assert binary_manager.llamacpp_knows("qwen4") is False
    with pytest.raises(RuntimeError, match="qwen4"):
        binary_manager.check_arch("qwen4", "Un modelo")
    exe.write_bytes(b"MZ, sin nombres")
    assert binary_manager.llamacpp_knows("qwen4") is None  # ante la duda no se prohíbe


# --- Elegir versión ------------------------------------------------------------------------------------


def test_se_elige_entre_las_versiones_publicadas(hub):
    hub("a/b", {"b-BF16.gguf": 15, "b-Q4_K_S.gguf": 4.1, "b-Q2_K.gguf": 2.9})
    m = _resuelve("a/b")
    assert optimizer.model_quants("llamacpp", m) == ["Q4_K_S", "Q2_K"]
    assert optimizer.quants_above_floor("llamacpp", "Q4_K_M", m) == ["Q4_K_S"]
    cfg = optimizer.get_optimal_config("llamacpp", m.id, quant_floor="Q4_K_M")
    assert cfg.quant == "Q4_K_S"


def test_si_solo_existe_muy_comprimido_se_ofrece_eso(hub):
    hub("a/b", {"b-IQ2_M.gguf": 2})
    m = _resuelve("a/b")
    assert optimizer.get_optimal_config("llamacpp", m.id, quant_floor="Q4_K_M").quant == "IQ2_M"


def test_si_no_cabe_se_propone_la_version_ligera(hub):
    hub("a/b", {"b-Q8_0.gguf": 370, "b-Q4_K_M.gguf": 300, "b-Q2_K.gguf": 280})
    m = _resuelve("a/b")
    cpu = CPUInfo(name="x", arch="x", physical_cores=8, logical_cores=16)
    hw = HardwareInfo(
        os="x", os_version="x", cpu=cpu, ram_gb=256, ram_available_gb=256, gpus=[],
        primary_vram_gb=0,
    )  # fmt: skip
    cfg = optimizer.get_optimal_config("llamacpp", m.id, hw, quant_floor="Q4_K_M")
    assert (cfg.status, cfg.quant) == ("disk", "Q4_K_M")
    assert optimizer.quant_candidates("llamacpp", m.id, hw)[0].quant == "Q4_K_M"


@pytest.mark.parametrize(
    ("quant", "bits"), [("Q4_K_XL", 4.4), ("Q2_K_L", 2.4), ("IQ3_XS", 3), ("F32", 32)]
)
def test_factor_de_las_versiones_que_no_estan_en_la_tabla(quant, bits):
    assert compat.quant_factor(quant) * 8 == pytest.approx(bits, abs=0.6)


# --- Descargar ------------------------------------------------------------------------------------------


def test_se_descargan_todos_los_trozos_a_su_carpeta(hub, monkeypatch, tmp_path):
    monkeypatch.setattr(model_manager, "MODELS_ROOT", tmp_path)
    trozos = {f"UD-Q4_K_M/b-Q4_K_M-0000{i}-of-00002.gguf": 1 for i in (1, 2)}
    hub("a/b", trozos)
    m = _resuelve("a/b")
    bajados: list[tuple[str, Path]] = []

    async def baja(url, destino, *a, **k):
        bajados.append((url, destino))
        destino.parent.mkdir(parents=True, exist_ok=True)
        destino.write_bytes(b"GGUF")

    monkeypatch.setattr(model_manager, "_download_resilient", baja)
    assert model_manager.gguf_installed(m, "Q4_K_M") is False
    ruta = asyncio.run(model_manager.ensure_gguf(m, "Q4_K_M"))
    assert ruta.name == "b-Q4_K_M-00001-of-00002.gguf"
    assert [u.split("/main/")[1] for u, _ in bajados] == list(trozos)
    assert all(tmp_path in d.parents for _, d in bajados)
    assert model_manager.gguf_installed(m, "Q4_K_M") is True
    with pytest.raises(RuntimeError, match="Q8_0"):
        asyncio.run(model_manager.ensure_gguf(m, "Q8_0"))


# --- Buscar ----------------------------------------------------------------------------------------------


def _fila(**d):
    snap = compat.HardwareSnapshot(vram_gb=8, ram_gb=32)
    base = {"id": "a/Modelo-7B-GGUF", "siblings": [{"rfilename": "m-Q4_K_M.gguf"}]}
    return hf_hub._row({**base, **d}, snap)


def test_un_denso_no_sale_como_moe():
    f = _fila(gguf={"total": 7_240_000_000, "architecture": "llama"})
    assert (f.params_b, f.status) == (7.24, "ok")


def test_si_hf_ha_contado_una_pieza_manda_el_nombre():
    piezas = [{"rfilename": "m-Q4_K_M.gguf"}, {"rfilename": "mmproj-F16.gguf"}]
    f = _fila(siblings=piezas, gguf={"total": 400_000_000, "architecture": "clip"})
    assert (f.params_b, f.architecture, f.vision) == (7.0, None, True)


def test_sin_tamano_fiable_no_se_inventa_un_veredicto():
    f = _fila(id="a/Modelo-GGUF", gguf={"total": 3000})
    assert (f.params_b, f.status, f.size_gb) == (None, None, None)


@pytest.mark.parametrize(
    "d",
    [
        {"pipeline_tag": "text-to-speech"},
        {"gguf": {"architecture": "flux"}},
        {"siblings": [{"rfilename": "adaptador-lora.gguf"}]},
        {"siblings": []},
    ],
)
def test_lo_que_no_conversa_no_sale_en_la_busqueda(d):
    assert _fila(**d) is None


@pytest.mark.parametrize(
    ("nombre", "esperado"),
    [
        ("Qwen4-35B-A3B", (35, 3)),
        ("Mixtral-8x7B-v0.1", (56, 14)),
        ("gemma-3-270m-it", (0.27, 0.27)),
        ("Llama-3.2-1B", (1, 1)),
        ("modelo-sin-tamano", None),
    ],
)
def test_tamano_en_el_nombre(nombre, esperado):
    assert hf_hub._size_in_name(nombre) == (pytest.approx(esperado) if esperado else None)


def test_la_busqueda_solo_manda_lo_que_se_busca(monkeypatch):
    pedidas: list[httpx.Request] = []

    def responde(req):
        pedidas.append(req)
        siguiente = '<https://huggingface.co/api/models?cursor=abc%3D&limit=30>; rel="next"'
        filas = [
            {"id": "a/M-7B-GGUF", "siblings": [{"rfilename": "m-Q4_K_M.gguf"}]},
            {"id": "a/M-70B-GGUF", "siblings": [{"rfilename": "m-Q4_K_M.gguf"}]},
        ]
        return httpx.Response(200, json=filas, headers={"link": siguiente})

    monkeypatch.setattr(
        hf_hub, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(responde))
    )
    monkeypatch.setattr(hf_hub, "_cache", {})

    async def dos_veces():
        await hf_hub.search("algo", "downloads", max_b=10)
        return await hf_hub.search("algo", "downloads", max_b=10)

    pagina = asyncio.run(dos_veces())
    assert len(pedidas) == 1  # la segunda sale de la caché
    assert pedidas[0].url.host == "huggingface.co"
    claves = set(pedidas[0].url.params.keys())
    assert claves == {"filter", "sort", "limit", "expand[]", "search", "num_parameters"}
    assert [f.name for f in pagina.rows] == ["M-7B"]
    assert pagina.next == "abc="


# --- Rutas ---------------------------------------------------------------------------------------------------


def test_rutas(hub):
    import main

    hub("a/b", {"b-Q5_K_M.gguf": 1})
    api = TestClient(main.app)
    r = api.post("/api/models/hub", json={"repo": "a/b"})
    assert r.status_code == 200, r.text
    mid = r.json()["id"]
    assert api.get(f"/api/models/{mid}").json()["name"] == "b"
    assert mid in {m["id"] for m in api.get("/api/models").json()}
    # Sin Q4_K_M publicada, la cuenta de la lista se hace con la que hay.
    filas = api.get("/api/models/compat/all", params={"engine": "llamacpp"}).json()
    assert {f["quant"] for f in filas if f["model"]["id"] == mid} == {"Q5_K_M"}
    quants = api.get("/api/optimize/quants", params={"engine": "llamacpp", "model_id": mid}).json()
    assert [q["quant"] for q in quants] == ["Q5_K_M"]
    assert api.delete(f"/api/models/hub/{mid}").status_code == 200
    assert api.get(f"/api/models/{mid}").status_code == 404
    r = api.post("/api/models/hub", json={"repo": "no/existe"})
    assert r.status_code == 404 and "no/existe" in r.json()["detail"]


# --- Cabeceras hostiles --------------------------------------------------------------------------


def test_un_tensor_con_miles_de_dimensiones_no_bloquea():
    """Multiplicarlas retenía el GIL segundos o minutos, y con él todo el backend."""
    datos = struct.pack("<IIQQ", 0x46554747, 3, 1, 0) + _texto("a")
    datos += struct.pack("<I", 30_000) + b"\xff" * 8 * 30_000 + bytes(12)
    with pytest.raises(ValueError, match="Invalid GGUF tensor"):
        gguf_reader.read_header(datos)


def test_una_cabecera_con_millones_de_capas_se_rechaza(hub):
    hub("a/b-GGUF", {"m-Q4_K_M.gguf": GB}, _cabecera(**{"llama.block_count": 2**32 - 1}))
    with pytest.raises(hf_hub.HubError) as e:
        asyncio.run(hf_hub.read("a/b-GGUF"))
    assert e.value.code == "unreadable"


@pytest.mark.parametrize(
    ("respuesta", "codigo"), [((401, "{}"), "notFound"), ((200, "<html>"), "offline")]
)
def test_lo_que_no_existe_y_lo_que_no_es_json_dan_un_error_claro(monkeypatch, respuesta, codigo):
    estado, cuerpo = respuesta
    red = httpx.MockTransport(lambda _: httpx.Response(estado, text=cuerpo))
    monkeypatch.setattr(hf_hub, "_client", lambda: httpx.AsyncClient(transport=red))
    with pytest.raises(hf_hub.HubError) as e:
        asyncio.run(hf_hub.read("a/b-GGUF"))
    assert e.value.code == codigo


def _array(clave: str, tipo: int, n: int, datos: bytes = b"") -> bytes:
    return _texto(clave) + struct.pack("<IIQ", 9, tipo, n) + datos


@pytest.mark.parametrize(
    "campos",
    [
        # Capas de menos que cero: el recuento daba billones de vueltas.
        {"llama.attention.shared_kv_layers": -(2**40), "llama.full_attention_interval": 2**50},
        {"llama.attention.shared_kv_layers": -5},
        {"llama.expert_count": 8, "llama.expert_used_count": "x"},
        {"general.file_type": [1, 2]},
        {"llama.attention.head_count": "x"},
        {"llama.context_length": -1, "llama.attention.key_length": 2**62},
        {"llama.nextn_predict_layers": -(2**40), "llama.expert_count": 8},
        {"llama.nextn_predict_layers": 40},
    ],
)
def test_campos_imposibles_acaban_pronto_y_con_un_error_entendible(hub, monkeypatch, campos):
    hub("a/b-GGUF", {"modelo.gguf": GB}, _cabecera())
    real = gguf_reader.read_header
    monkeypatch.setattr(
        gguf_reader, "read_header", lambda d: (real(d)[0] | campos, real(d)[1] | {"x_exps.w": 9})
    )

    async def leer():
        return await asyncio.wait_for(hf_hub.read("a/b-GGUF"), 5)

    try:
        modelo = asyncio.run(leer())
        assert modelo.n_layer == 32 and modelo.max_ctx > 0 and (modelo.kv_bytes or 0) >= 0
    except hf_hub.HubError as e:
        assert e.code == "unreadable"


def test_lo_que_tarda_una_cabecera_no_depende_de_lo_que_declara():
    inicio = struct.pack("<IIQQ", 0x46554747, 3, 0, 1)
    lleno = bytes(4 * 1024**2)
    t = time.perf_counter()
    meta, _ = gguf_reader.read_header(inicio + _array("k", 0, len(lleno), lleno))
    assert meta == {"k": f"<array[{len(lleno)}]>"}
    for tipo in (0, 8, 9, 10):  # octetos, textos, arrays dentro de arrays y enteros
        with pytest.raises((struct.error, ValueError)):
            gguf_reader.read_header(inicio + _array("k", tipo, 2**63, bytes(1000)))
    assert time.perf_counter() - t < 1
