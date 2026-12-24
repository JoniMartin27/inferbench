"""Descarga y caché de binarios nativos de motores (alternativa a Docker).

Soporta llama.cpp y stable-diffusion.cpp: descarga el paquete pre-built de las releases
oficiales de GitHub, lo extrae a `%APPDATA%/InferBench/binaries/<motor>/` (o ~/.inferbench/
en Linux/Mac) y devuelve la ruta al servidor (`llama-server[.exe]`, `sd-server[.exe]`).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import tarfile
import threading
import time
import uuid
import zipfile
from pathlib import Path
from typing import Any, Awaitable, Callable
from urllib.parse import urlparse

import httpx
from loguru import logger

from .model_manager import path_lock, run_cancellable, run_in_thread

# Hosts de los que aceptamos descargar binarios ejecutables. Defensa de cadena de
# suministro: si un redirect (follow_redirects=True) apuntara fuera de GitHub, se aborta.
_TRUSTED_DL_HOSTS = ("github.com", "githubusercontent.com")


def _is_trusted_dl_host(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return any(host == h or host.endswith("." + h) for h in _TRUSTED_DL_HOSTS)


def _parse_sha256_digest(digest: str | None) -> str | None:
    """Normaliza el campo `digest` de la API de GitHub a un hex sha256 en minúsculas.

    GitHub lo entrega como "sha256:<64 hex>". Devolvemos None si falta o no es sha256
    (no verificamos contra un algoritmo que no calculamos).
    """
    if not digest or not digest.lower().startswith("sha256:"):
        return None
    hexpart = digest.split(":", 1)[1].strip().lower()
    return hexpart if re.fullmatch(r"[0-9a-f]{64}", hexpart) else None


_ARCHIVE_SUFFIXES = (".zip", ".tar.gz", ".tgz")


def _check_member_path(name: str, dest: Path) -> None:
    """Rechaza nombres con path traversal: `../../x` o absolutos escribirían fuera de `dest`."""
    if not (dest / name).resolve().is_relative_to(dest.resolve()):
        raise RuntimeError(f"Path traversal detected in archive: {name!r}")


def _safe_extractall(zf: zipfile.ZipFile, dest: Path) -> None:
    """Extrae un zip validando cada ruta y restaurando los permisos POSIX que traiga.

    `zipfile` descarta los permisos: en Linux/macOS los binarios quedaban sin poder
    ejecutarse.
    """
    for member in zf.infolist():
        _check_member_path(member.filename, dest)
    for member in zf.infolist():
        out = Path(zf.extract(member, dest))
        mode = (member.external_attr >> 16) & 0o777
        if os.name != "nt" and mode and not member.is_dir():
            out.chmod(mode | 0o600)


def _safe_extract_tar(tf: tarfile.TarFile, dest: Path) -> None:
    """Extrae un tar con el filtro "data" (enlaces que salen fuera, dispositivos, setuid…)."""
    members = tf.getmembers()
    for member in members:
        _check_member_path(member.name, dest)
    try:
        for member in members:
            tf.extract(member, dest, filter="data")
    except tarfile.FilterError as e:
        raise RuntimeError(f"Unsafe entry in archive: {e}") from e


def _extract_archive(_stop: threading.Event, archive: Path, dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    if archive.name.lower().endswith(".zip"):
        with zipfile.ZipFile(archive) as zf:
            _safe_extractall(zf, dest)
    else:
        with tarfile.open(archive, "r:gz") as tf:
            _safe_extract_tar(tf, dest)


# Builds alternativas de llama.cpp que no queremos (y paquetes sin el servidor), salvo que
# se pidan: ver `_match_asset`.
EXCLUDE_TERMS_NEED = [
    "vulkan",
    "hip",
    "rocm",
    "sycl",
    "kompute",
    "openvino",
    "opencl",
    "snapdragon",
    "android",
    "kleidiai",
    "xcframework",
]

BIN_ROOT = (
    Path(os.environ["APPDATA"]) / "InferBench" / "binaries"
    if os.name == "nt" and "APPDATA" in os.environ
    else Path.home() / ".inferbench" / "binaries"
)

LLAMACPP_REPO = "ggml-org/llama.cpp"

ProgressCb = Callable[[dict], Awaitable[None]] | None


def _accelerator() -> str:
    try:
        from .hardware import llamacpp_accelerator

        return llamacpp_accelerator()
    except Exception as e:
        logger.debug(f"detect_hardware() falló, asumiendo sin gráfica: {e}")
        return "cpu"


def _llamacpp_variant_terms() -> list[str]:
    """Términos requeridos en el nombre del asset para esta máquina."""
    sysname = platform.system()
    machine = platform.machine().lower()
    arch = "arm64" if "arm" in machine or machine == "aarch64" else "x64"

    if sysname == "Windows":
        return ["win", _accelerator(), arch]
    if sysname == "Darwin":
        return ["macos", arch]
    if sysname == "Linux":
        acelerador = _accelerator()  # la de CPU no lo dice en su nombre
        return ["ubuntu", *([acelerador] if acelerador != "cpu" else []), arch]
    raise RuntimeError(f"Unsupported operating system: {sysname}")


def _llamacpp_term_options() -> list[list[str]]:
    """Las variantes que valen aquí, de mejor a peor, por si una release no trae la primera."""
    terms = _llamacpp_variant_terms()
    pedido = next((t for t in terms if t in ("cuda", "vulkan")), None)
    if pedido is None:
        return [terms]
    en_cpu = [t for t in terms if t != pedido]
    if terms[0] == "win":
        en_cpu.insert(1, "cpu")
    vulkan = [[terms[0], "vulkan", terms[-1]]] if pedido == "cuda" else []
    return [terms, *vulkan, en_cpu]


def _exe_name() -> str:
    return "llama-server.exe" if os.name == "nt" else "llama-server"


def _llamacpp_dir() -> Path:
    return BIN_ROOT / "llamacpp"


def llamacpp_binary_path() -> Path:
    """Devuelve dónde estaría el binario, exista o no."""
    return _llamacpp_dir() / _exe_name()


def llamacpp_installed() -> bool:
    return llamacpp_binary_path().exists()


def llamacpp_fully_installed() -> bool:
    """True si la instalación está completa (binario y, en CUDA, sus DLLs)."""
    return _install_complete(_llamacpp_dir(), _exe_name(), _llamacpp_variant_terms())


def _archs_blob() -> bytes:
    """El código de las bibliotecas de llama.cpp instaladas, donde van los nombres de las
    arquitecturas que saben cargar."""
    carpeta = _llamacpp_dir()
    rutas = {
        p.resolve()
        for patron in ("llama.dll", "libllama.so*", "libllama*.dylib", _exe_name())
        for p in carpeta.glob(patron)
        if p.is_file()
    }
    clave = tuple(sorted((str(p), p.stat().st_mtime_ns) for p in rutas))
    if _ARCHS.get("clave") != clave:
        _ARCHS.update(clave=clave, blob=b"".join(p.read_bytes() for p in sorted(rutas)))
    return _ARCHS["blob"]


_ARCHS: dict[str, Any] = {}


def llamacpp_knows(arch: str) -> bool | None:
    """¿Sabe el llama.cpp instalado cargar esa arquitectura? None si no se puede saber.

    Se busca su nombre en el binario: no hay orden que las liste, y preguntar cargando el modelo
    obligaría a descargarlo antes. Ante la duda dice que sí, y el error lo dará el motor.
    """
    if not llamacpp_installed():
        return None
    try:
        blob = _archs_blob()
    except OSError as e:
        logger.warning(f"No se pudo leer la biblioteca de llama.cpp: {e}")
        return None
    if b"llama\0" not in blob:
        return None
    return arch.encode("utf-8", "replace") + b"\0" in blob


def check_arch(arch: str | None, name: str) -> None:
    """Con el motor ya listo: error claro si aun así no puede con el modelo."""
    if arch and llamacpp_knows(arch) is False:
        raise RuntimeError(
            f"The installed llama.cpp (b{llamacpp_build()}) does not support «{arch}» models, "
            f"so it can't load {name}."
        )


_latest: dict[str, tuple[float, int | None]] = {}


async def latest_llamacpp_build() -> int | None:
    """Build más nueva publicada para este equipo, o None si no se puede saber. Dura una hora."""
    hecho = _latest.get("build")
    if hecho and time.monotonic() - hecho[0] < 3600:
        return hecho[1]
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(15.0), follow_redirects=True) as client:
            tag, _, _ = await _find_release(
                client, LLAMACPP_REPO, _llamacpp_term_options(), EXCLUDE_TERMS_NEED
            )
    except (httpx.HTTPError, RuntimeError, ValueError) as e:
        logger.warning(f"No se pudo mirar la última versión de llama.cpp: {e}")
        return None
    m = re.fullmatch(r"b(\d+)", tag)
    _latest["build"] = (time.monotonic(), int(m[1]) if m else None)
    return _latest["build"][1]


_BUILDS: dict[tuple[str, int], int | None] = {}  # (exe, mtime) → build que dice --version


def llamacpp_build() -> int | None:
    """Número de build (bNNNNN) del llama.cpp instalado, o None si no se puede saber.

    Sin marcador hay que preguntárselo al binario: lanza un proceso, no llamar en el bucle.
    """
    marker = _read_marker(_llamacpp_dir()) or {}
    if m := re.fullmatch(r"b(\d+)", str(marker.get("release"))):
        return int(m.group(1))
    exe = llamacpp_binary_path()
    try:
        clave = (str(exe), exe.stat().st_mtime_ns)
        if clave not in _BUILDS:
            r = subprocess.run(
                [str(exe), "--version"],
                capture_output=True,
                timeout=20,
                cwd=str(exe.parent),
                stdin=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            # Antes «version: 9090 (5757c4dcb)»; ahora «version: 1.2.0-dev (build 13683, …)».
            m = re.search(rb"version: (?:.*\(build )?(\d+)[ ,]", r.stdout + r.stderr)
            _BUILDS[clave] = int(m.group(1)) if m else None
        return _BUILDS[clave]
    except (OSError, subprocess.SubprocessError) as e:
        logger.warning(f"No se pudo leer la versión de {exe}: {e}")
        return None


def llamacpp_own_cuda() -> bool:
    """¿La compiló el usuario con CUDA (en Linux es habitual)? No se cambia."""
    carpeta = _llamacpp_dir()
    return (
        platform.system() != "Windows"
        and _read_marker(carpeta) is None
        and any(carpeta.glob("*ggml-cuda*"))
    )


def llamacpp_ready(min_build: int | None = None) -> bool:
    """¿Está completo y es al menos de esa build? Puede lanzar un proceso (llamacpp_build).

    Si no se puede saber la versión se da por buena: será una compilación del usuario.
    """
    if not llamacpp_fully_installed():
        return False
    build = llamacpp_build() if min_build else None
    if build is None or build >= (min_build or 0):
        return True
    if llamacpp_own_cuda():
        logger.warning(f"llama.cpp b{build} es anterior a la b{min_build} que pide el modelo")
        return True
    return False


# ---------------------------------------------------------------------------
# Instalación común a los dos motores
# ---------------------------------------------------------------------------

# Se escribe lo último, dentro del directorio que luego se mueve entero a su sitio.
_MARKER_NAME = ".inferbench-install.json"
_RELEASES_PER_PAGE = 30
_RELEASES_MAX_PAGES = 3
_STALE_STAGING_S = 24 * 3600
_RENAME_RETRY_S = 0.3


def _wants_cuda(terms: list[str]) -> bool:
    return any("cuda" in t for t in terms)


def _wants_gpu(terms: list[str]) -> str | None:
    """Qué acelerador piden esos términos: «cuda», «vulkan» o ninguno."""
    return "cuda" if _wants_cuda(terms) else "vulkan" if "vulkan" in terms else None


_CUDART_LIBS = (
    ("cudart64_*.dll", "cublas64_*.dll", "cublasLt64_*.dll"),
    ("libcudart.so*", "libcublas.so*", "libcublasLt.so*"),
)


def _has_cudart_libs(directory: Path) -> bool:
    """¿Están las TRES bibliotecas del runtime CUDA? Si falta una, el motor cae a CPU sin avisar."""
    return any(all(any(directory.glob(p)) for p in juego) for juego in _CUDART_LIBS)


def _read_marker(directory: Path) -> dict | None:
    try:
        marker = json.loads((directory / _MARKER_NAME).read_text("utf-8"))
    except (OSError, ValueError):
        return None
    return marker if isinstance(marker, dict) else None


def _install_complete(directory: Path, exe_name: str, terms: list[str]) -> bool:
    exe = directory / exe_name
    # Sin permiso de ejecución (así quedaba sd.cpp en Linux/macOS) no hay nada que aprovechar.
    if not exe.is_file() or not os.access(exe, os.X_OK):
        return False
    marker = _read_marker(directory)
    if marker is None:
        # Instalación anterior al marcador, o del usuario: vale si tiene todo, para no volver
        # a bajarla. Fuera de Windows, la nuestra de entonces era solo de CPU.
        quiere = _wants_gpu(terms)
        if quiere is None or (quiere == "cuda" and _has_cudart_libs(directory)):
            return True
        if quiere == "cuda" and "win" in terms:
            return False
        solo_cpu = any(directory.glob("*ggml-cpu*")) and not any(
            any(directory.glob(f"*ggml-{b}*")) for b in ("cuda", "vulkan", "hip", "sycl", "opencl")
        )
        return not solo_cpu
    # `wanted_cuda` es de cuando solo se sabía acelerar con NVIDIA.
    pedido = marker.get("wanted_gpu", "cuda" if marker.get("wanted_cuda") else None)
    if (quiere := _wants_gpu(terms)) and quiere != pedido:
        return False  # se instaló sin esa gráfica y ahora la hay
    return all((directory / name).is_file() for name in marker.get("required", []))


def _cuda_version(asset_name: str) -> str | None:
    """Versión CUDA del nombre del asset: 'cuda-12.4' → '12.4', 'cuda12' y 'cu12' → '12'."""
    m = re.search(r"cu(?:da)?[-_]?(\d{1,2}(?:\.\d+)?)", asset_name.lower())
    return m.group(1) if m else None


def _match_asset(assets: list[dict], terms: list[str], excludes: list[str]) -> dict | None:
    """Asset principal con binarios: incluye todos los términos y ninguna build alternativa.

    Si hay varias versiones de CUDA, la más baja: funciona con más versiones del driver.
    """
    banned = [ex for ex in (*excludes, "cudart") if ex not in terms]
    if not _wants_cuda(terms):
        banned.append("cuda")
    found = []
    for a in assets:
        n = a["name"].lower()
        if not n.endswith(_ARCHIVE_SUFFIXES) or a.get("state", "uploaded") != "uploaded":
            continue
        if all(t in n for t in terms) and not any(ex in n for ex in banned):
            found.append(a)

    def cuda_key(a: dict) -> list[int]:
        return [int(x) for x in (_cuda_version(a["name"]) or "0").split(".")]

    return min(found, key=cuda_key, default=None)


def _match_cudart_asset(assets: list[dict], main_name: str) -> dict | None:
    """Asset cudart del mismo sistema y versión de CUDA que el binario principal, o None."""
    principal = main_name.lower()
    version = _cuda_version(principal)
    sistema = "ubuntu" if "ubuntu" in principal else "win"
    arch = "arm64" if "arm64" in principal else "x64"
    for a in assets:
        n = a["name"].lower()
        if a.get("state", "uploaded") != "uploaded" or not n.endswith(_ARCHIVE_SUFFIXES):
            continue
        if all(t in n for t in ("cudart", sistema, arch)) and _cuda_version(n) == version:
            return a
    return None


async def _find_release(
    client: httpx.AsyncClient, repo: str, term_options: list[list[str]], excludes: list[str]
) -> tuple[str, dict, dict | None]:
    """(tag, asset principal, asset cudart) de la release más nueva que sirva.

    No vale `releases/latest`: en llama.cpp las estables no llevan binarios y las que sí
    los llevan (bNNNNN) van marcadas como prerelease. El binario y las DLL de CUDA salen
    siempre de la misma release. `term_options` va por orden de preferencia.
    """
    pages: list[list[dict]] = []
    for terms in term_options:
        for n in range(_RELEASES_MAX_PAGES):
            if n == len(pages):
                if pages and len(pages[-1]) < _RELEASES_PER_PAGE:
                    break  # la página anterior ya era la última
                r = await client.get(
                    f"https://api.github.com/repos/{repo}/releases",
                    params={"per_page": _RELEASES_PER_PAGE, "page": n + 1},
                    headers={"Accept": "application/vnd.github+json"},
                )
                r.raise_for_status()
                pages.append(r.json())
            for release in pages[n]:
                if release.get("draft"):
                    continue
                assets = release.get("assets", [])
                main = _match_asset(assets, terms, excludes)
                if main is None:
                    continue
                cudart = None
                if _wants_cuda(terms):
                    cudart = _match_cudart_asset(assets, main["name"])
                    if cudart is None:
                        continue
                return release.get("tag_name", "?"), main, cudart
        logger.warning(f"{repo}: ninguna release reciente trae un asset para {terms}")
    raise RuntimeError(
        f"No compatible build found in the latest releases of {repo} "
        f"(looked for: {'-'.join(term_options[0])})"
    )


def _flatten_nested_dir(found: Path, target: Path) -> None:
    """Si el binario quedó anidado (ej. `bin/`) tras extraer, sube sus hermanos (DLLs
    incluidas) al directorio raíz del motor. No pisa archivos ya presentes en `target`.
    """
    if found.parent == target:
        return
    for item in list(found.parent.iterdir()):
        dest = target / item.name
        if dest.exists():
            continue
        item.rename(dest)


_FETCH_RETRIES = 5  # fallos seguidos sin avanzar
_FETCH_BACKOFF_S = 1.5
_CHUNK = 131072


async def _fetch_archive(
    client: httpx.AsyncClient, asset: dict, archive: Path, progress: ProgressCb, label: str
) -> str:
    """Baja el asset a `archive` y devuelve su sha256. Un corte se reanuda donde se quedó."""
    url, name, size = asset["browser_download_url"], asset["name"], asset.get("size", 0)
    downloaded, last_pct, failures = 0, -1.0, 0
    hasher = hashlib.sha256()
    with open(archive, "wb") as f:
        while True:
            inicio = downloaded
            headers = {"Range": f"bytes={downloaded}-"} if downloaded else {}
            try:
                async with client.stream("GET", url, headers=headers) as resp:
                    resp.raise_for_status()
                    # Tras seguir redirects, el host final también debe ser de GitHub.
                    if not _is_trusted_dl_host(str(resp.url)):
                        raise RuntimeError(f"Download redirected to an untrusted host: {resp.url}")
                    if downloaded and resp.status_code != 206:  # no reanuda: desde cero
                        f.seek(0)
                        f.truncate()
                        inicio = downloaded = 0
                        hasher = hashlib.sha256()
                    async for chunk in resp.aiter_bytes(chunk_size=_CHUNK):
                        f.write(chunk)
                        hasher.update(chunk)
                        downloaded += len(chunk)
                        pct = round(downloaded / size * 100, 1) if size else 0.0
                        if progress and size and abs(pct - last_pct) >= 0.5:
                            await progress(
                                {
                                    "phase": "download",
                                    "label": label,
                                    "name": name,
                                    "downloaded": downloaded,
                                    "size": size,
                                    "pct": pct,
                                }
                            )
                            last_pct = pct
                return hasher.hexdigest()
            except httpx.HTTPError as e:
                code = e.response.status_code if isinstance(e, httpx.HTTPStatusError) else None
                failures = 1 if downloaded > inicio else failures + 1
                if (code and code < 500 and code not in (408, 429)) or failures > _FETCH_RETRIES:
                    raise
                espera = _FETCH_BACKOFF_S * 2 ** (failures - 1)
                logger.warning(f"Corte al bajar {name} ({e!r}); reintento en {espera:.0f} s")
                await asyncio.sleep(espera)


async def _download_archive(
    client: httpx.AsyncClient,
    asset: dict,
    work_dir: Path,
    dest_dir: Path,
    progress: ProgressCb,
    label: str,
) -> None:
    """Descarga un asset (.zip o .tar.gz) en `work_dir`, verifica su sha256 y lo extrae en
    `dest_dir`. El archivo descargado se borra siempre."""
    url = asset["browser_download_url"]
    if not _is_trusted_dl_host(url):
        raise RuntimeError(f"Untrusted download URL (host outside GitHub): {url}")
    size = asset.get("size", 0)
    name = asset["name"]
    # Digest esperado que publica la API de GitHub (formato "sha256:abc…"). Viaja por
    # TLS desde un host confiable (api.github.com), así que sirve de ancla de integridad
    # de cadena de suministro: verificamos que los bytes descargados casan con él.
    expected_digest = _parse_sha256_digest(asset.get("digest"))
    logger.info(f"Descargando {label}: {name} ({size / 1e6:.1f} MB)")
    if progress:
        await progress(
            {"phase": "download", "name": name, "size": size, "downloaded": 0, "label": label}
        )

    archive = work_dir / Path(name).name
    try:
        actual_digest = await _fetch_archive(client, asset, archive, progress, label)

        # Si GitHub publicó el digest, debe casar. Si no, la descarga está corrupta o el
        # asset manipulado: se aborta sin extraer nada.
        if expected_digest:
            if actual_digest != expected_digest:
                raise RuntimeError(
                    f"SHA-256 checksum mismatch for {name}: "
                    f"expected {expected_digest}, got {actual_digest}. Download aborted."
                )
            logger.info(f"Checksum verificado para {name}: sha256:{actual_digest}")
        else:
            # La release no expone digest (assets antiguos): no podemos verificar, pero
            # dejamos el hash en el log para auditoría/reproducibilidad.
            logger.warning(
                f"{name} sin digest en la API de GitHub; no se pudo verificar. "
                f"sha256 calculado: {actual_digest}"
            )

        if progress:
            await progress({"phase": "extract", "label": label, "name": name})
        await run_in_thread(_extract_archive, archive, dest_dir)
    finally:
        archive.unlink(missing_ok=True)


def _locate_exe(root: Path, exe_names: list[str]) -> Path:
    """Encuentra el servidor extraído y lo deja con su nombre canónico (`exe_names[0]`)."""
    for name in exe_names:
        found = next(root.rglob(name), None)
        if found:
            if found.name != exe_names[0]:
                found = found.rename(found.with_name(exe_names[0]))
            return found
    contents = sorted(p.name for p in root.rglob("*") if p.is_file())[:30]
    raise RuntimeError(
        f"{exe_names[0]} not found after extracting. Contents: {contents or '(empty)'}"
    )


def _finish_staging(
    _stop: threading.Event, root: Path, cudart_root: Path | None, exe_names: list[str], info: dict
) -> None:
    """Deja `root` como quedará instalado: aplanado, con las DLL de CUDA, ejecutable y marcado."""
    _flatten_nested_dir(_locate_exe(root, exe_names), root)
    exe = root / exe_names[0]
    if os.name != "nt":
        exe.chmod(exe.stat().st_mode | 0o755)

    required = [exe.name]
    if cudart_root is not None:
        libs = [p for patron in ("*.dll", "*.so", "*.so.*") for p in cudart_root.rglob(patron)]
        for lib in libs:
            os.replace(lib, root / lib.name)
            required.append(lib.name)
        if not _has_cudart_libs(root):
            raise RuntimeError(f"The CUDA runtime package is incomplete: {sorted(required[1:])}")
    marker = {**info, "required": required}
    (root / _MARKER_NAME).write_text(json.dumps(marker, indent=2), "utf-8")


def _rename_dir(src: Path, dst: Path) -> None:
    """rename con unos reintentos: en Windows el antivirus retiene lo recién extraído."""
    for attempt in range(10):
        try:
            src.rename(dst)
            return
        except PermissionError:
            if attempt == 9:
                raise
            time.sleep(_RENAME_RETRY_S)


def _replace_dir(_stop: threading.Event, new: Path, target: Path, old: Path) -> None:
    """Pone `new` en el sitio de `target`, dejando lo anterior en `old`."""
    had_previous = target.exists()
    # Sin nuestra marca puede ser un motor que puso el usuario a mano: no se borra. Se aparta
    # directamente fuera de la carpeta temporal, que se elimina pase lo que pase.
    ajeno = had_previous and _read_marker(target) is None
    if ajeno:
        old = target.with_name(f"{target.name}-previous-{uuid.uuid4().hex[:6]}")
    if had_previous:
        try:
            _rename_dir(target, old)
        except OSError as e:
            raise RuntimeError(
                f"Cannot replace {target} because its files are in use. "
                "Stop the running engine and try again."
            ) from e
    try:
        _rename_dir(new, target)
    except OSError:
        if had_previous:
            _rename_dir(old, target)
        raise
    if ajeno:
        logger.warning(f"Había una instalación ajena o incompleta en {target}: queda en {old}")


def _clean_stale_staging(_stop: threading.Event, target: Path) -> None:
    """Borra restos de instalaciones interrumpidas. Solo los de hace más de un día: uno
    reciente puede ser de otro proceso que está instalando ahora."""
    for path in target.parent.glob(f".{target.name}-*.tmp"):
        try:
            if time.time() - path.stat().st_mtime > _STALE_STAGING_S:
                shutil.rmtree(path, ignore_errors=True)
        except OSError:
            continue


async def _install_engine(
    *,
    name: str,
    repo: str,
    target: Path,
    exe_names: list[str],
    term_options: list[list[str]],
    excludes: list[str],
    label_prefix: str,
    progress: ProgressCb,
    cancel_event: asyncio.Event | None,
    ready: Callable[[], bool],
    before_swap: Callable[[], Awaitable[Any]] | None = None,
) -> Path:
    """Instala un motor en `target` si `ready` dice que hace falta. Devuelve la ruta al binario.

    Todo se prepara en un directorio temporal hermano y se mueve al final, así que un corte
    a medias nunca deja algo que parezca instalado.
    """
    exe = target / exe_names[0]
    wanted = term_options[0]

    async def install() -> Path:
        async with path_lock(target):
            if await asyncio.to_thread(ready):
                return exe
            logger.info(f"Buscando release de {name}: opciones={term_options}")
            if progress:
                await progress({"phase": "lookup", "message": f"Looking up {name} releases…"})
            await run_in_thread(_clean_stale_staging, target)
            staging = target.parent / f".{target.name}-{uuid.uuid4().hex[:8]}.tmp"
            staging.mkdir(parents=True)
            try:
                root = staging / "main"
                cudart_root = None
                async with httpx.AsyncClient(
                    timeout=httpx.Timeout(60.0), follow_redirects=True
                ) as client:
                    tag, main, cudart = await _find_release(client, repo, term_options, excludes)
                    await _download_archive(
                        client, main, staging, root, progress, f"{label_prefix}main"
                    )
                    if cudart:
                        cudart_root = staging / "cudart"
                        await _download_archive(
                            client, cudart, staging, cudart_root, progress, f"{label_prefix}cudart"
                        )
                info = {"release": tag, "asset": main["name"], "wanted_gpu": _wants_gpu(wanted)}
                await run_in_thread(_finish_staging, root, cudart_root, exe_names, info)
                if before_swap:
                    await before_swap()
                await run_in_thread(_replace_dir, root, target, staging / "old")
            finally:
                await asyncio.to_thread(shutil.rmtree, staging, ignore_errors=True)
            if progress:
                await progress({"phase": "done", "path": str(exe)})
            return exe

    return await run_cancellable(install(), cancel_event, f"{name} installation cancelled")


async def install_llamacpp(
    progress: ProgressCb = None,
    cancel_event: asyncio.Event | None = None,
    min_build: int | None = None,
    before_swap: Callable[[], Awaitable[Any]] | None = None,
) -> Path:
    """Descarga y extrae llama.cpp si no existe, o si es anterior a `min_build`.

    Solo se actualiza cuando un modelo lo pide: cambiar de motor entre dos mediciones las hace
    menos comparables. Windows no deja sustituir un ejecutable en marcha: páralo en
    `before_swap`, que corre con todo ya descargado. Si la descarga falla, sigue en pie.

    Para builds CUDA, descarga ADEMÁS el paquete cudart con las bibliotecas de CUDA. Sin
    ellas, ggml-cuda falla al cargar y el motor cae a CPU silenciosamente.
    """
    return await _install_engine(
        name="llama.cpp",
        repo=LLAMACPP_REPO,
        target=_llamacpp_dir(),
        # Algunas releases antiguas lo nombran "server".
        exe_names=[_exe_name(), "server.exe" if os.name == "nt" else "server"],
        term_options=_llamacpp_term_options(),
        excludes=EXCLUDE_TERMS_NEED,
        label_prefix="",
        progress=progress,
        cancel_event=cancel_event,
        ready=lambda: llamacpp_ready(min_build),
        before_swap=before_swap,
    )


_DEVICE = re.compile(r"^\s+\w+: .+ \((\d+) MiB, (\d+) MiB free\)\s*$", re.MULTILINE)


def llamacpp_devices() -> list[tuple[float, float]] | None:
    """(total, libre) en GB de cada gráfica que ve el llama.cpp instalado. None si no lo dice.

    Es la única medida de la VRAM libre sin NVIDIA. Lanza un proceso: no llamar en el bucle.
    """
    from .native_runtime import engine_env

    exe = llamacpp_binary_path()
    if not exe.exists():
        return None
    try:
        r = subprocess.run(
            [str(exe), "--list-devices"],
            capture_output=True,
            timeout=30,
            cwd=str(exe.parent),
            env=engine_env(exe),
            stdin=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError) as e:
        logger.warning(f"llama.cpp no pudo listar las gráficas: {e}")
        return None
    salida = (r.stdout + r.stderr).decode("utf-8", "replace")
    if r.returncode != 0 or "available devices" not in salida.lower():
        return None
    return [(int(t) / 1024, int(libre) / 1024) for t, libre in _DEVICE.findall(salida)]


def llamacpp_status() -> dict:
    """Estado del binario llama.cpp."""
    exe = llamacpp_binary_path()
    return {
        "installed": exe.exists(),
        "path": str(exe),
        "dir": str(_llamacpp_dir()),
    }


# ---------------------------------------------------------------------------
# stable-diffusion.cpp (generación de imagen)
#
# Mismo patrón que llama.cpp: zip de binarios precompilados de las releases de GitHub +
# zip cudart aparte con las DLLs del runtime CUDA. La diferencia está en cómo se nombran
# los assets: sd.cpp usa "sd-master-<hash>-bin-win-cuda12-x64.zip" para CUDA y
# "sd-master-<hash>-bin-win-cpu-x64.zip" para CPU (las releases antiguas traían en su lugar
# avx/avx2/avx512/noavx).
# ---------------------------------------------------------------------------

SD_REPO = "leejet/stable-diffusion.cpp"
# Builds alternativas que nunca queremos (aceleradores que no soportamos aquí).
_SD_EXCLUDE_TERMS = ["vulkan", "rocm", "hip", "sycl", "kompute"]


def _sd_server_exe_name() -> str:
    return "sd-server.exe" if os.name == "nt" else "sd-server"


def _stablediffusion_dir() -> Path:
    return BIN_ROOT / "stablediffusion"


def stablediffusion_binary_path() -> Path:
    """Dónde estaría el binario `sd-server`, exista o no."""
    return _stablediffusion_dir() / _sd_server_exe_name()


def stablediffusion_installed() -> bool:
    return stablediffusion_binary_path().exists()


def stablediffusion_fully_installed() -> bool:
    """True si la instalación está completa (binario y, en CUDA, sus DLLs)."""
    return _install_complete(
        _stablediffusion_dir(), _sd_server_exe_name(), _stablediffusion_variant_terms()
    )


def _stablediffusion_variant_terms() -> list[str]:
    """Términos requeridos en el nombre del asset de sd.cpp para esta máquina.

    En Linux no publican versión CUDA: con NVIDIA también va la de Vulkan.
    """
    sysname = platform.system()
    machine = platform.machine().lower()
    arm = "arm" in machine or machine == "aarch64"

    if sysname == "Windows":
        acelerador = _accelerator()
        return ["win", "cuda12" if acelerador == "cuda" else acelerador, "x64"]
    if sysname == "Darwin":
        return ["darwin", "arm64" if arm else "x64"]
    if sysname == "Linux":
        arch = "arm64" if arm else "x86_64"
        return ["linux", arch, *(["vulkan"] if _accelerator() != "cpu" else [])]
    raise RuntimeError(f"Unsupported operating system for stable-diffusion.cpp: {sysname}")


def _match_sd_asset(assets: list[dict], terms: list[str]) -> dict | None:
    """Asset principal de sd.cpp para esos términos exactos, o None."""
    return _match_asset(assets, terms, _SD_EXCLUDE_TERMS)


async def install_stablediffusion(
    progress: ProgressCb = None, cancel_event: asyncio.Event | None = None
) -> Path:
    """Descarga y extrae stable-diffusion.cpp si no existe. Devuelve ruta a `sd-server`.

    Mismo camino que `install_llamacpp`, incluidas las DLLs del runtime CUDA.
    """
    terms = _stablediffusion_variant_terms()
    options = [terms]
    if "win" in terms:
        options += [t for t in (["win", "cpu", "x64"], ["win", "avx2", "x64"]) if t != terms]
    elif "vulkan" in terms:
        options.append(terms[:-1])
    return await _install_engine(
        name="stable-diffusion.cpp",
        repo=SD_REPO,
        target=_stablediffusion_dir(),
        exe_names=[_sd_server_exe_name()],
        term_options=options,
        excludes=_SD_EXCLUDE_TERMS,
        label_prefix="sd-",
        progress=progress,
        cancel_event=cancel_event,
        ready=stablediffusion_fully_installed,
    )


def stablediffusion_status() -> dict:
    """Estado del binario stable-diffusion.cpp."""
    exe = stablediffusion_binary_path()
    return {
        "installed": exe.exists(),
        "path": str(exe),
        "dir": str(_stablediffusion_dir()),
    }
