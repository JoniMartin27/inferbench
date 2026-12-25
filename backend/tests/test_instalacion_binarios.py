"""Instalación de los binarios de llama.cpp y stable-diffusion.cpp desde GitHub.

Los nombres de los assets son los reales de b13599 y master-1282 (2026-12-22).
"""

import asyncio
import hashlib
import io
import os
import stat
import tarfile
import types
import zipfile

import httpx
import pytest

from core import binary_manager as bm
from engines.llamacpp import LlamaCppEngine

_CUDART = ("cudart64_12.dll", "cublas64_12.dll", "cublasLt64_12.dll")
_CUDART_LINUX = ("libcudart.so.12", "libcublas.so.12", "libcublasLt.so.12")

_ASSETS_LLAMA = [
    "cudart-llama-{t}-bin-ubuntu-cuda-12.8-x64.tar.gz",
    "cudart-llama-bin-win-cuda-13.5-arm64.zip",
    "cudart-llama-bin-win-cuda-13.5-x64.zip",
    "cudart-llama-bin-win-cuda-12.4-x64.zip",
    "llama-{t}-bin-android-arm64.tar.gz",
    "llama-{t}-bin-linux-arm64-snapdragon.tar.gz",
    "llama-{t}-bin-macos-arm64.tar.gz",
    "llama-{t}-bin-ubuntu-cuda-12.8-x64.tar.gz",
    "llama-{t}-bin-ubuntu-openvino-2026.5.1-x64.tar.gz",
    "llama-{t}-bin-ubuntu-sycl-fp16-x64.tar.gz",
    "llama-{t}-bin-ubuntu-vulkan-arm64.tar.gz",
    "llama-{t}-bin-ubuntu-vulkan-x64.tar.gz",
    "llama-{t}-bin-ubuntu-arm64.tar.gz",
    "llama-{t}-bin-ubuntu-x64.tar.gz",
    "llama-{t}-bin-win-cpu-arm64.zip",
    "llama-{t}-bin-win-cuda-13.5-x64.zip",
    "llama-{t}-bin-win-cuda-12.4-x64.zip",
    "llama-{t}-bin-win-openvino-2026.5.1-x64.zip",
    "llama-{t}-bin-win-rocm-10.0-x64.zip",
    "llama-{t}-bin-win-vulkan-x64.zip",
    "llama-{t}-bin-win-cpu-x64.zip",
    "llama-{t}-xcframework.zip",
]

_ASSETS_SD = [
    "cudart-sd-bin-win-cu12-x64.zip",
    "sd-{t}-bin-Darwin-macOS-26.7.3-arm64.zip",
    "sd-{t}-bin-Linux-Ubuntu-24.04-x86_64-rocm-10.1.0.zip",
    "sd-{t}-bin-Linux-Ubuntu-24.04-x86_64-vulkan.zip",
    "sd-{t}-bin-Linux-Ubuntu-24.04-x86_64.zip",
    "sd-{t}-bin-win-cuda12-x64.zip",
    "sd-{t}-bin-win-rocm-10.1.0-x64.zip",
    "sd-{t}-bin-win-vulkan-x64.zip",
    "sd-{t}-bin-win-cpu-x64.zip",
]


def _zip(ficheros: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for nombre, datos in ficheros.items():
            z.writestr(nombre, datos)
    return buf.getvalue()


def _tar(ficheros: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as t:
        for nombre, datos in ficheros.items():
            info = tarfile.TarInfo(nombre)
            info.size, info.mode = len(datos), 0o755
            t.addfile(info, io.BytesIO(datos))
    return buf.getvalue()


def _contenido(nombre: str) -> bytes:
    """Paquete verosímil para ese asset. El contenido del exe dice de qué asset salió."""
    if "ubuntu-cuda" in nombre and nombre.startswith("cudart"):
        return _tar({f"{nombre.removesuffix('.tar.gz')}/{d}": b"d" for d in _CUDART_LINUX})
    if nombre.startswith("cudart"):
        return _zip({d: nombre.encode() for d in _CUDART})
    servidor = "sd-server" if nombre.startswith("sd-") else "llama-server"
    if nombre.endswith(".zip"):
        return _zip({servidor + s: nombre.encode() for s in (".exe", "")} | {"ggml.dll": b"d"})
    raiz = nombre.removesuffix(".tar.gz")
    return _tar({f"{raiz}/{servidor}{s}": nombre.encode() for s in (".exe", "")})


class GitHub:
    def __init__(self) -> None:
        self.releases: list[dict] = []
        self.ficheros: dict[str, bytes] = {}
        self.bajados: list[str] = []
        self.colgar = False

    def release(self, tag: str, nombres: list[str], **extra) -> None:
        assets = []
        for plantilla in nombres:
            nombre = plantilla.format(t=tag)
            url = f"https://github.com/o/r/releases/download/{tag}/{nombre}"
            datos = _contenido(nombre)
            self.ficheros[url] = datos
            digest = "sha256:" + hashlib.sha256(datos).hexdigest()
            asset = {"name": nombre, "browser_download_url": url, "size": len(datos)}
            assets.append({**asset, "digest": digest})
        self.releases.append({"tag_name": tag, "assets": assets, "draft": False, **extra})

    def cambiar(self, parte: str, datos: bytes) -> None:
        for r in self.releases:
            for a in r["assets"]:
                if parte in a["name"]:
                    self.ficheros[a["browser_download_url"]] = datos
                    a["digest"] = "sha256:" + hashlib.sha256(datos).hexdigest()

    def __call__(self, req: httpx.Request) -> httpx.Response:
        if req.url.host == "api.github.com":
            if req.url.path.endswith("/latest"):  # lo que publica llama.cpp de verdad
                return httpx.Response(200, json={"tag_name": "v1.2.0", "assets": []})
            n, pag = int(req.url.params["per_page"]), int(req.url.params.get("page", 1))
            return httpx.Response(200, json=self.releases[(pag - 1) * n : pag * n])
        self.bajados.append(str(req.url))
        if self.colgar:
            return httpx.Response(200, stream=_Colgado())
        return httpx.Response(200, content=self.ficheros[str(req.url)])


class _Colgado(httpx.AsyncByteStream):
    async def __aiter__(self):
        yield b"PK"
        await asyncio.sleep(3600)


@pytest.fixture
def gh(monkeypatch, tmp_path):
    fake = GitHub()
    real = httpx.AsyncClient

    def cliente(*args, **kwargs):
        return real(*args, **{**kwargs, "transport": httpx.MockTransport(fake)})

    monkeypatch.setattr(httpx, "AsyncClient", cliente)
    monkeypatch.setattr(bm, "BIN_ROOT", tmp_path / "binaries")
    monkeypatch.setattr(bm, "_RENAME_RETRY_S", 0)
    return fake


@pytest.fixture
def maquina(monkeypatch):
    def poner(
        sistema: str, arq: str = "AMD64", nvidia: bool = False, marca: str | None = None
    ) -> None:
        monkeypatch.setattr(bm.platform, "system", lambda: sistema)
        monkeypatch.setattr(bm.platform, "machine", lambda: arq)
        marca = "nvidia" if nvidia else marca
        gpus = [types.SimpleNamespace(vendor=marca)] if marca else []
        hw = types.SimpleNamespace(gpus=gpus)
        monkeypatch.setattr("core.hardware.detect_hardware", lambda: hw)

    return poner


def _restos() -> list[str]:
    return sorted(p.name for p in bm.BIN_ROOT.iterdir()) if bm.BIN_ROOT.exists() else []


# --- Elección de la release y del asset --------------------------------------


@pytest.mark.parametrize(
    ("sistema", "arq", "nvidia", "esperado"),
    [
        ("Windows", "AMD64", False, "llama-b2-bin-win-cpu-x64.zip"),
        ("Windows", "AMD64", True, "llama-b2-bin-win-cuda-12.4-x64.zip"),
        ("Linux", "x86_64", False, "llama-b2-bin-ubuntu-x64.tar.gz"),
        ("Linux", "aarch64", False, "llama-b2-bin-ubuntu-arm64.tar.gz"),
        ("Darwin", "arm64", False, "llama-b2-bin-macos-arm64.tar.gz"),
    ],
)
async def test_llamacpp_elige_el_asset_de_cada_plataforma(
    gh, maquina, sistema, arq, nvidia, esperado
):
    maquina(sistema, arq, nvidia)
    gh.release("v1.2.0", ["nightly-tag.txt"])
    gh.release("b3", _ASSETS_LLAMA, draft=True)
    gh.release("b2", _ASSETS_LLAMA, prerelease=True)
    gh.release("b1", _ASSETS_LLAMA, prerelease=True)
    exe = await bm.install_llamacpp()
    assert exe == bm.llamacpp_binary_path()
    assert exe.read_bytes().decode() == esperado
    assert bm.llamacpp_fully_installed()
    assert _restos() == ["llamacpp"]


@pytest.mark.parametrize(
    ("sistema", "arq", "nvidia", "esperado"),
    [
        ("Windows", "AMD64", False, "sd-m2-bin-win-cpu-x64.zip"),
        ("Windows", "AMD64", True, "sd-m2-bin-win-cuda12-x64.zip"),
        ("Linux", "x86_64", False, "sd-m2-bin-Linux-Ubuntu-24.04-x86_64.zip"),
        ("Darwin", "arm64", False, "sd-m2-bin-Darwin-macOS-26.7.3-arm64.zip"),
    ],
)
async def test_sdcpp_elige_el_asset_de_cada_plataforma(gh, maquina, sistema, arq, nvidia, esperado):
    maquina(sistema, arq, nvidia)
    gh.release("m2", _ASSETS_SD)
    exe = await bm.install_stablediffusion()
    assert exe.read_bytes().decode() == esperado
    assert bm.stablediffusion_fully_installed()


@pytest.mark.parametrize(
    ("sistema", "arq", "marca", "llama", "sd"),
    [
        ("Windows", "AMD64", "amd", "win-vulkan-x64", "win-vulkan-x64"),
        ("Windows", "AMD64", "intel", "win-vulkan-x64", "win-vulkan-x64"),
        ("Windows", "ARM64", None, "win-cpu-arm64", "win-cpu-x64"),
        ("Linux", "x86_64", "nvidia", "ubuntu-cuda-12.8-x64", "24.04-x86_64-vulkan"),
        ("Linux", "x86_64", "amd", "ubuntu-vulkan-x64", "24.04-x86_64-vulkan"),
        ("Linux", "aarch64", "amd", "ubuntu-vulkan-arm64", None),
    ],
)
async def test_cada_grafica_baja_la_version_que_la_aprovecha(
    gh, maquina, sistema, arq, marca, llama, sd
):
    maquina(sistema, arq, marca=marca)
    gh.release("b2", _ASSETS_LLAMA)
    exe = await bm.install_llamacpp()
    assert exe.read_bytes().decode().startswith(f"llama-b2-bin-{llama}.")
    assert bm.llamacpp_fully_installed()
    if (sistema, marca) == ("Linux", "nvidia"):
        assert all((exe.parent / lib).is_file() for lib in _CUDART_LINUX)
    gh.releases.clear()
    gh.release("m2", _ASSETS_SD)
    if sd:
        assert f"{sd}.zip" in (await bm.install_stablediffusion()).read_bytes().decode()
        assert bm.stablediffusion_fully_installed()


async def test_si_la_release_no_trae_cuda_para_linux_se_usa_vulkan(gh, maquina):
    maquina("Linux", "x86_64", nvidia=True)
    gh.release("b1", [a for a in _ASSETS_LLAMA if "cuda" not in a])
    assert b"ubuntu-vulkan-x64" in (await bm.install_llamacpp()).read_bytes()
    assert bm.llamacpp_fully_installed()  # no se vuelve a buscar en cada arranque


@pytest.mark.parametrize("marcador", ['{"wanted_cuda": false}', None])
def test_la_version_de_cpu_se_cambia_si_ahora_hay_una_amd(gh, maquina, marcador):
    """Lo que tienen instalado hoy quienes usan una AMD o Linux: el motor sin acelerar."""
    maquina("Linux", "x86_64", marca="amd")
    d = bm._llamacpp_dir()
    d.mkdir(parents=True)
    bm.llamacpp_binary_path().write_bytes(b"viejo")
    bm.llamacpp_binary_path().chmod(0o755)
    assert bm.llamacpp_fully_installed()  # sin nada más: lo compiló el usuario
    (d / "libggml-cpu-haswell.so").write_bytes(b"")
    if marcador:
        (d / bm._MARKER_NAME).write_text(marcador, "utf-8")
    assert not bm.llamacpp_fully_installed()
    maquina("Linux", "x86_64")
    assert bm.llamacpp_fully_installed()


def test_una_nvidia_ya_instalada_no_se_vuelve_a_bajar(gh, maquina):
    maquina("Windows", nvidia=True)
    d = bm._llamacpp_dir()
    d.mkdir(parents=True)
    bm.llamacpp_binary_path().write_bytes(b"x")
    bm.llamacpp_binary_path().chmod(0o755)
    (d / bm._MARKER_NAME).write_text('{"wanted_cuda": true}', "utf-8")
    assert bm.llamacpp_fully_installed()


@pytest.mark.parametrize(
    ("salida", "codigo", "esperado"),
    [
        (
            b"load_backend: loaded Vulkan backend\nAvailable devices:\n"
            b"  Vulkan0: AMD Radeon RX 7800 XT (RADV NAVI32) (16368 MiB, 15360 MiB free)\n"
            b"  Vulkan1: AMD Radeon Graphics (31744 MiB, 30720 MiB free)\n",
            0,
            [(16368 / 1024, 15.0), (31.0, 30.0)],
        ),
        (b"Available devices:\n", 0, []),
        (b"error: unknown argument: --list-devices", 1, None),
    ],
)
def test_la_memoria_libre_la_dice_el_motor(gh, maquina, monkeypatch, salida, codigo, esperado):
    maquina("Linux", marca="amd")
    assert bm.llamacpp_devices() is None  # sin instalar no hay a quién preguntar
    bm._llamacpp_dir().mkdir(parents=True)
    bm.llamacpp_binary_path().write_bytes(b"x")
    r = types.SimpleNamespace(stdout=b"", stderr=salida, returncode=codigo)
    monkeypatch.setattr(bm.subprocess, "run", lambda *a, **k: r)
    assert bm.llamacpp_devices() == esperado


async def test_sdcpp_acepta_el_nombre_antiguo_avx2(gh, maquina):
    maquina("Windows")
    gh.release("m1", ["sd-{t}-bin-win-avx2-x64.zip"])
    exe = await bm.install_stablediffusion()
    assert b"avx2" in exe.read_bytes()


async def test_busca_en_paginas_siguientes(gh, maquina):
    maquina("Windows")
    for i in range(35):
        gh.release(f"v{i}", ["nightly-tag.txt"])
    gh.release("b1", _ASSETS_LLAMA)
    assert b"b1" in (await bm.install_llamacpp()).read_bytes()


async def test_la_dll_de_cuda_sale_de_la_misma_release_y_version(gh, maquina):
    maquina("Windows", nvidia=True)
    # b2 tiene el binario 12.4, pero solo el cudart 13.5: no vale mezclar.
    sin_cudart = [a for a in _ASSETS_LLAMA if a != "cudart-llama-bin-win-cuda-12.4-x64.zip"]
    gh.release("b2", sin_cudart)
    gh.release("b1", _ASSETS_LLAMA)
    await bm.install_llamacpp()
    assert [u.rsplit("/", 2)[1:] for u in gh.bajados] == [
        ["b1", "llama-b1-bin-win-cuda-12.4-x64.zip"],
        ["b1", "cudart-llama-bin-win-cuda-12.4-x64.zip"],
    ]


async def test_sin_asset_compatible_el_error_es_claro(gh, maquina):
    maquina("Darwin", "x86_64")
    gh.release("b1", _ASSETS_LLAMA)
    with pytest.raises(RuntimeError, match="No compatible build found.*macos-x64"):
        await bm.install_llamacpp()
    assert not bm.llamacpp_installed()


def test_la_imagen_docker_es_la_del_repo_actual():
    assert LlamaCppEngine().meta.image == "ghcr.io/ggml-org/llama.cpp:server-cuda"


# --- Instalaciones a medias --------------------------------------------------


async def test_si_falla_la_segunda_descarga_no_queda_nada_instalado(gh, maquina):
    maquina("Windows", nvidia=True)
    gh.release("b1", _ASSETS_LLAMA)
    cudart = next(a for a in gh.releases[0]["assets"] if "win-cuda-12.4" in a["name"])
    cudart["digest"] = "sha256:" + "0" * 64
    with pytest.raises(RuntimeError, match="SHA-256 checksum mismatch"):
        await bm.install_llamacpp()
    assert not bm.llamacpp_installed()
    assert _restos() == []


async def test_un_zip_corrupto_no_deja_restos(gh, maquina):
    maquina("Windows")
    gh.release("b1", _ASSETS_LLAMA)
    gh.cambiar("win-cpu-x64", b"esto no es un zip")
    with pytest.raises(zipfile.BadZipFile):
        await bm.install_llamacpp()
    assert not bm.llamacpp_installed()
    assert _restos() == []


async def test_un_cudart_incompleto_se_rechaza(gh, maquina):
    maquina("Windows", nvidia=True)
    gh.release("b1", _ASSETS_LLAMA)
    gh.cambiar("cudart-llama-bin-win-cuda-12.4", _zip({"cudart64_12.dll": b"d"}))
    with pytest.raises(RuntimeError, match="CUDA runtime package is incomplete"):
        await bm.install_llamacpp()
    assert not bm.llamacpp_installed()


async def test_se_exigen_todas_las_dll_que_traia_el_cudart(gh, maquina):
    maquina("Windows", nvidia=True)
    gh.release("b1", _ASSETS_LLAMA)
    gh.cambiar(
        "cudart-llama-bin-win-cuda-12.4", _zip({d: b"d" for d in (*_CUDART, "nueva64_12.dll")})
    )
    await bm.install_llamacpp()
    assert bm.llamacpp_fully_installed()
    (bm._llamacpp_dir() / "nueva64_12.dll").unlink()
    assert not bm.llamacpp_fully_installed()


async def test_una_instalacion_rota_se_rehace_entera(gh, maquina):
    maquina("Windows", nvidia=True)
    d = bm._llamacpp_dir()
    d.mkdir(parents=True)
    bm.llamacpp_binary_path().write_bytes(b"viejo")
    (d / "cudart64_12.dll").write_bytes(b"viejo")
    assert not bm.llamacpp_fully_installed()  # faltan cublas y cublasLt
    gh.release("b1", _ASSETS_LLAMA)
    exe = await bm.install_llamacpp()
    assert exe.read_bytes() != b"viejo"
    # No la instaló la app: se aparta, no se borra.
    [copia] = bm.BIN_ROOT.glob("llamacpp-previous-*")
    assert (copia / exe.name).read_bytes() == b"viejo"
    assert _restos() == sorted(["llamacpp", copia.name])


@pytest.mark.parametrize("reanuda", [True, False])
async def test_un_corte_a_media_descarga_se_reintenta(gh, maquina, monkeypatch, reanuda):
    maquina("Windows")
    monkeypatch.setattr(bm, "_FETCH_BACKOFF_S", 0)
    gh.release("b1", _ASSETS_LLAMA)
    monkeypatch.setattr(bm, "_CHUNK", 10)
    original, rangos = GitHub.__call__, []

    class _Corta(httpx.AsyncByteStream):
        def __init__(self, datos):
            self.datos = datos

        async def __aiter__(self):
            yield self.datos
            raise httpx.ReadError("corte")

    def con_corte(self, req):
        resp = original(self, req)
        if req.url.host == "api.github.com":
            return resp
        rango = req.headers.get("range")
        rangos.append(rango)
        if rango is None and len(rangos) == 1:
            return httpx.Response(200, stream=_Corta(resp.content[:10]))
        if rango and reanuda:
            return httpx.Response(206, content=resp.content[10:])
        return resp

    monkeypatch.setattr(GitHub, "__call__", con_corte)
    assert (await bm.install_llamacpp()).is_file()
    assert rangos == [None, "bytes=10-"]


async def test_un_servidor_caido_acaba_en_error(gh, maquina, monkeypatch):
    maquina("Windows")
    monkeypatch.setattr(bm, "_FETCH_BACKOFF_S", 0)
    gh.release("b1", _ASSETS_LLAMA)
    original, intentos = GitHub.__call__, []

    def caido(self, req):
        if req.url.host == "api.github.com":
            return original(self, req)
        intentos.append(1)
        return httpx.Response(503)

    monkeypatch.setattr(GitHub, "__call__", caido)
    with pytest.raises(httpx.HTTPStatusError):
        await bm.install_llamacpp()
    assert len(intentos) == bm._FETCH_RETRIES + 1
    assert _restos() == []


async def test_si_la_reinstalacion_falla_se_conserva_lo_anterior(gh, maquina):
    maquina("Windows", nvidia=True)
    bm._llamacpp_dir().mkdir(parents=True)
    bm.llamacpp_binary_path().write_bytes(b"viejo")
    gh.release("b1", _ASSETS_LLAMA)
    gh.cambiar("win-cuda-12.4", b"roto")
    with pytest.raises(zipfile.BadZipFile):
        await bm.install_llamacpp()
    assert bm.llamacpp_binary_path().read_bytes() == b"viejo"


@pytest.mark.parametrize("nvidia", [True, False])
async def test_una_instalacion_buena_sin_marcador_no_se_vuelve_a_bajar(gh, maquina, nvidia):
    maquina("Windows", nvidia=nvidia)
    d = bm._llamacpp_dir()
    d.mkdir(parents=True)
    bm.llamacpp_binary_path().write_bytes(b"viejo")
    bm.llamacpp_binary_path().chmod(0o755)
    for dll in _CUDART if nvidia else ():
        (d / dll).write_bytes(b"d")
    assert bm.llamacpp_fully_installed()
    assert (await bm.install_llamacpp()).read_bytes() == b"viejo"
    assert gh.bajados == []


async def test_solo_se_actualiza_si_el_modelo_pide_una_build_mas_nueva(gh, maquina):
    maquina("Windows")
    gh.release("b100", _ASSETS_LLAMA)
    await bm.install_llamacpp()
    assert bm.llamacpp_build() == 100
    gh.releases.clear()
    gh.release("b200", _ASSETS_LLAMA)
    for pedida in (None, 99, 100):
        assert bm.llamacpp_ready(pedida)
        await bm.install_llamacpp(min_build=pedida)
    assert len(gh.bajados) == 1
    assert not bm.llamacpp_ready(101)
    await bm.install_llamacpp(min_build=101)
    assert bm.llamacpp_build() == 200 and bm.llamacpp_ready(101)


async def test_el_motor_se_para_con_la_version_nueva_ya_descargada(gh, maquina):
    maquina("Windows")
    gh.release("b100", _ASSETS_LLAMA)
    await bm.install_llamacpp()
    gh.releases.clear()
    gh.release("b200", _ASSETS_LLAMA)
    al_parar = []

    async def para():
        al_parar.append((len(gh.bajados), bm.llamacpp_build()))

    await bm.install_llamacpp(min_build=101, before_swap=para)
    assert al_parar == [(2, 100)] and bm.llamacpp_build() == 200
    await bm.install_llamacpp(min_build=101, before_swap=para)
    assert len(al_parar) == 1


async def test_en_linux_no_se_cambia_una_compilacion_cuda_propia(gh, maquina, monkeypatch):
    maquina("Linux")
    bm._llamacpp_dir().mkdir(parents=True)
    bm.llamacpp_binary_path().write_bytes(b"propio")
    monkeypatch.setattr(bm, "llamacpp_fully_installed", lambda: True)
    monkeypatch.setattr(bm, "llamacpp_build", lambda: 9090)
    assert not bm.llamacpp_ready(9222)
    (bm._llamacpp_dir() / "libggml-cuda.so").write_bytes(b"")
    assert bm.llamacpp_ready(9222)


@pytest.mark.parametrize(
    ("salida", "build"),
    [
        (b"version: 9090 (5757c4dcb)\nbuilt with", 9090),
        (b"version: 1.2.0-dev (build 13683, commit d5805a310)\nbuilt with", 13683),
        (b"version: 1.2.0 (propia)", None),
    ],
)
async def test_sin_marcador_la_build_se_le_pregunta_al_binario(
    maquina, gh, monkeypatch, salida, build
):
    maquina("Windows")
    bm._llamacpp_dir().mkdir(parents=True)
    bm.llamacpp_binary_path().write_bytes(b"viejo")
    bm.llamacpp_binary_path().chmod(0o755)
    r = types.SimpleNamespace(stdout=b"", stderr=salida)
    monkeypatch.setattr(bm.subprocess, "run", lambda *a, **k: r)
    assert bm.llamacpp_build() == build
    # Si no se sabe, es una compilación del usuario: no se le pisa.
    assert bm.llamacpp_ready(9222) is (build != 9090)


async def test_dos_instalaciones_a_la_vez_bajan_una_sola_vez(gh, maquina):
    maquina("Windows")
    gh.release("b1", _ASSETS_LLAMA)
    await asyncio.gather(bm.install_llamacpp(), bm.install_llamacpp())
    assert len(gh.bajados) == 1


async def test_cancelar_una_instalacion_atascada(gh, maquina):
    maquina("Windows")
    gh.release("b1", _ASSETS_LLAMA)
    gh.colgar = True
    cancelar = asyncio.Event()
    asyncio.get_running_loop().call_later(0.1, cancelar.set)
    with pytest.raises(asyncio.CancelledError, match="cancelled"):
        await asyncio.wait_for(bm.install_llamacpp(cancel_event=cancelar), 5)
    assert _restos() == []


# --- Extracción --------------------------------------------------------------


@pytest.mark.parametrize("nombre", ["../fuera.txt", "a/../../fuera.txt"])
@pytest.mark.parametrize("formato", ["zip", "tar.gz"])
def test_se_rechaza_el_path_traversal(tmp_path, nombre, formato):
    paquete = tmp_path / f"x.{formato}"
    paquete.write_bytes((_zip if formato == "zip" else _tar)({nombre: b"x"}))
    with pytest.raises(RuntimeError, match="Path traversal detected"):
        bm._extract_archive(None, paquete, tmp_path / "dest")
    assert not (tmp_path / "fuera.txt").exists()


def test_se_rechaza_un_enlace_del_tar_que_sale_fuera(tmp_path):
    paquete = tmp_path / "x.tar.gz"
    with tarfile.open(paquete, "w:gz") as t:
        enlace = tarfile.TarInfo("libggml.so")
        enlace.type, enlace.linkname = tarfile.SYMTYPE, "../../fuera"
        t.addfile(enlace)
    with pytest.raises(RuntimeError, match="Unsafe entry in archive"):
        bm._extract_archive(None, paquete, tmp_path / "dest")


async def test_en_posix_el_servidor_queda_ejecutable(gh, maquina, monkeypatch):
    # En Windows el bit no existe: se comprueba que se pide, y en POSIX el bit de verdad.
    maquina("Linux", "x86_64")
    gh.release("m1", _ASSETS_SD)
    if os.name != "nt":
        exe = await bm.install_stablediffusion()
        assert exe.stat().st_mode & stat.S_IXUSR
        return
    root = bm.BIN_ROOT / "main"
    root.mkdir(parents=True)
    exe = root / "sd-server"
    exe.write_bytes(b"x")
    pedidos = []
    monkeypatch.setattr(type(exe), "chmod", lambda self, modo: pedidos.append((self.name, modo)))
    falso = types.SimpleNamespace(name="posix", replace=os.replace)
    monkeypatch.setattr(bm, "os", falso)
    bm._finish_staging(None, root, None, ["sd-server"], {})
    assert [n for n, modo in pedidos if modo & 0o111 == 0o111] == ["sd-server"]
