"""Descarga y caché de modelos GGUF desde Hugging Face."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import threading
import weakref
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Awaitable, Callable, Coroutine
from urllib.parse import quote

import httpx
from loguru import logger

from .models_catalog import Model

MODELS_ROOT = (
    Path(os.environ["APPDATA"]) / "InferBench" / "models"
    if os.name == "nt" and "APPDATA" in os.environ
    else Path.home() / ".inferbench" / "models"
)

# Caché de existencia de recursos remotos. Clave: (namespace, resource).
# Valor: (existe: bool, expira: datetime). TTL de 20 minutos.
_exists_cache: dict[tuple[str, str], tuple[bool, datetime]] = {}
_EXISTS_CACHE_TTL = timedelta(minutes=20)
_files_cache: dict[str, tuple[list[str], datetime]] = {}

# Descargas resilientes: reintentos con backoff exponencial. Las descargas de
# GGUF pueden ser de decenas de GB; un corte de red no debe tirar todo el trabajo.
# El contador vuelve a cero cada vez que un intento avanza: solo se agota si la red lleva
# unos dos minutos y medio sin dar un byte.
_MAX_DL_RETRIES = 8
_DL_BACKOFF_BASE = 1.5  # segundos: 1.5, 3, 6, 12, 24, 48, 60 entre reintentos
_DL_BACKOFF_MAX = 60.0
# Sin timeout de lectura, una conexión muerta dejaba la descarga colgada para siempre.
_DL_TIMEOUT = httpx.Timeout(60.0, connect=30.0)
_NET_SEMAPHORE: asyncio.Semaphore | None = None  # inicializado lazy (necesita loop)


def _net_sem() -> asyncio.Semaphore:
    global _NET_SEMAPHORE
    if _NET_SEMAPHORE is None:
        _NET_SEMAPHORE = asyncio.Semaphore(6)  # máx 6 requests en paralelo
    return _NET_SEMAPHORE


def _cache_get(key: tuple[str, str]) -> bool | None:
    entry = _exists_cache.get(key)
    if entry and datetime.now() < entry[1]:
        return entry[0]
    return None


def _cache_set(key: tuple[str, str], exists: bool) -> None:
    _exists_cache[key] = (exists, datetime.now() + _EXISTS_CACHE_TTL)


async def hf_file_exists(repo: str, filename: str) -> bool:
    """HEAD check contra HuggingFace para un archivo concreto (ej. .gguf).

    Cachea 20 min. En error de red devuelve True para no bloquear al usuario.
    HF devuelve 401/403 (no 404) para archivos inexistentes en repos públicos.
    """
    key = ("hf_file", f"{repo}/{filename}")
    cached = _cache_get(key)
    if cached is not None:
        return cached

    url = f"https://huggingface.co/{repo}/resolve/main/{filename}"
    async with _net_sem():
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(8.0, connect=5.0), follow_redirects=True
            ) as client:
                resp = await client.head(url)
                exists = resp.status_code not in (401, 403, 404)
        except Exception:
            logger.debug(f"hf_file_exists timeout/error: {url}")
            return True  # en error de red, asumir que existe

    _cache_set(key, exists)
    logger.debug(f"HF HEAD {url} → exists={exists}")
    return exists


async def hf_repo_exists(repo: str) -> bool:
    """Verifica si un repo de HuggingFace existe (para vLLM / SGLang / TGI).

    Todos los repos HF válidos tienen README.md; lo usamos como sonda.
    """
    return await hf_file_exists(repo, "README.md")


async def ollama_model_exists(tag: str) -> bool:
    """Verifica si un tag de Ollama existe en el registro público (registry.ollama.ai).

    Sigue el protocolo OCI de manifests. Cachea 20 min.
    Devuelve True en caso de error de red para no bloquear al usuario.
    """
    key = ("ollama", tag)
    cached = _cache_get(key)
    if cached is not None:
        return cached

    model_name, _, version = tag.partition(":")
    version = version or "latest"
    url = f"https://registry.ollama.ai/v2/library/{model_name}/manifests/{version}"
    headers = {"Accept": "application/vnd.oci.image.manifest.v1+json"}

    async with _net_sem():
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(8.0, connect=5.0), follow_redirects=True
            ) as client:
                resp = await client.head(url, headers=headers)
                exists = resp.status_code not in (401, 403, 404)
        except Exception:
            logger.debug(f"ollama_model_exists timeout/error: {tag}")
            return True

    _cache_set(key, exists)
    logger.debug(f"Ollama registry {tag} → exists={exists}")
    return exists


ProgressCb = Callable[[dict], Awaitable[None]] | None


def _dir_of(repo: str) -> Path:
    return MODELS_ROOT / repo.replace("/", "__")


def _repo_dir(model: Model) -> Path:
    return _dir_of(model.hf_gguf.repo)


def _model_file(model: Model, quant: str) -> Path:
    if not model.hf_gguf:
        raise RuntimeError(f"Model {model.id} has no HF GGUF source configured")
    if rutas := model.hf_gguf.files.get(quant):
        return _repo_dir(model) / rutas[0]  # llama.cpp encuentra los demás trozos
    return _repo_dir(model) / model.hf_gguf.file_template.format(quant=quant)


# ---- GGUF multi-parte (modelos enormes partidos en shards -00001-of-000NN.gguf) ----
def _shard_base(model: Model, quant: str) -> str:
    """Nombre base sin .gguf del fichero de un quant, p.ej. 'Model-Q4_K_M'."""
    name = model.hf_gguf.file_template.format(quant=quant)
    return name[:-5] if name.endswith(".gguf") else name


def _cached_shard1(model: Model, quant: str) -> Path | None:
    """Shard 1 ya cacheada de un quant multi-parte (puede estar en subdir), o None."""
    repo_dir = _repo_dir(model)
    if not repo_dir.exists():
        return None
    matches = sorted(repo_dir.glob(f"**/{_shard_base(model, quant)}-00001-of-*.gguf"))
    return matches[0] if matches else None


def _multipart_installed(model: Model, quant: str) -> bool:
    """¿Están TODOS los shards del quant ya en disco? (el total va en el nombre -of-000NN)."""
    s1 = _cached_shard1(model, quant)
    if not s1:
        return False
    m = re.search(r"-00001-of-(\d{5})\.gguf$", s1.name)
    if not m:
        return False
    total = int(m.group(1))
    return all(
        (s1.parent / re.sub(r"-00001-of-", f"-{i:05d}-of-", s1.name)).exists()
        for i in range(1, total + 1)
    )


def _filter_shards(rfilenames: list[str], base: str) -> list[str]:
    """De una lista de rfilenames, los shards `<base>-NNNNN-of-NNNNN.gguf`, ordenados.

    Ancla también el inicio del nombre de fichero (tras el último '/'): sin esto, un
    `base` que sea sufijo de otro modelo del mismo repo (ej. 'Model-Q4_K_M' dentro de
    'Big-Model-Q4_K_M-00001-of-00002.gguf') colaría shards de un modelo distinto.
    """
    pat = re.compile(r"(?:^|/)" + re.escape(base) + r"-\d{5}-of-\d{5}\.gguf$")
    return sorted(f for f in rfilenames if pat.search(f))


async def _fetch_shard_files(repo: str, base: str) -> list[str]:
    """rfilenames de los shards de `base` en el repo (vía HF API), ordenados. [] si no hay."""
    url = f"https://huggingface.co/api/models/{repo}"
    async with httpx.AsyncClient(timeout=httpx.Timeout(30.0), follow_redirects=True) as client:
        resp = await client.get(url, headers={"User-Agent": "inferbench"})
        resp.raise_for_status()
        data = resp.json()
    return _filter_shards([s.get("rfilename", "") for s in data.get("siblings", [])], base)


def _quants_from_filenames(file_template: str, filenames: list[str]) -> list[str]:
    """Deriva las cuantizaciones de una lista de nombres de fichero que casan el
    `file_template` (con {quant}). Ordenadas por calidad descendente. Pura (sin red)."""
    if "{quant}" not in file_template:
        return []
    pat = re.compile(
        "^" + re.escape(file_template).replace(re.escape("{quant}"), r"([A-Za-z0-9_.]+)") + "$"
    )
    found: set[str] = set()
    for f in filenames:
        name = (f or "").rsplit("/", 1)[-1]
        m = pat.match(name)
        if m:
            found.add(m.group(1))
    # Orden aproximado por calidad descendente (Q8 mejor que Q4 mejor que IQ2…).
    order = {
        "Q8_0": 0,
        "Q6_K": 1,
        "Q5_K_M": 2,
        "Q5_K_S": 3,
        "Q4_K_M": 4,
        "Q4_K_S": 5,
        "IQ4_XS": 6,
        "Q3_K_M": 7,
        "IQ3_M": 8,
        "Q2_K": 9,
        "IQ2_M": 10,
        "IQ2_XS": 11,
        "IQ2_XXS": 12,
        "IQ1_M": 13,
        "IQ1_S": 14,
    }
    return sorted(found, key=lambda q: order.get(q, 99))


async def available_quants(model: Model) -> list[str]:
    """Cuantizaciones realmente publicadas en el repo HF del modelo, derivadas de los
    ficheros que casan su `file_template`. Devuelve [] si no hay repo o falla la red
    (best-effort: solo se usa para enriquecer mensajes de error, nunca en el happy path)."""
    if model.hf_gguf and model.hf_gguf.files:
        return list(model.hf_gguf.files)
    if not model.hf_gguf or "{quant}" not in model.hf_gguf.file_template:
        return []
    url = f"https://huggingface.co/api/models/{model.hf_gguf.repo}"
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(15.0), follow_redirects=True) as client:
            resp = await client.get(url, headers={"User-Agent": "inferbench"})
            resp.raise_for_status()
            data = resp.json()
    except Exception:
        return []
    names = [s.get("rfilename") or "" for s in data.get("siblings", [])]
    return _quants_from_filenames(model.hf_gguf.file_template, names)


def gguf_path(model: Model, quant: str) -> Path:
    if model.hf_gguf and model.hf_gguf.multipart:
        s1 = _cached_shard1(model, quant)
        if s1:
            return s1  # llama.cpp carga el resto de shards del mismo dir
    return _model_file(model, quant)


async def _repo_files(repo: str) -> list[str]:
    """Ficheros de un repo de Hugging Face. Se recuerdan 20 minutos."""
    guardado = _files_cache.get(repo)
    if guardado and datetime.now() < guardado[1]:
        return guardado[0]
    async with httpx.AsyncClient(timeout=httpx.Timeout(15.0), follow_redirects=True) as client:
        resp = await client.get(
            f"https://huggingface.co/api/models/{repo}", headers={"User-Agent": "inferbench"}
        )
        resp.raise_for_status()
        nombres = [s.get("rfilename") or "" for s in resp.json().get("siblings", [])]
    _files_cache[repo] = (nombres, datetime.now() + _EXISTS_CACHE_TTL)
    return nombres


async def quant_published(model: Model, quant: str) -> bool:
    """¿Está publicada (o ya descargada) esta versión? Sin red se supone que sí."""
    if not model.hf_gguf:
        return False
    if gguf_installed(model, quant):
        return True
    if model.hf_gguf.files:
        return quant in model.hf_gguf.files
    if model.hf_gguf.multipart:
        try:
            nombres = await _repo_files(model.hf_gguf.repo)
        except (httpx.HTTPError, ValueError):
            return True
        return bool(_filter_shards(nombres, _shard_base(model, quant)))
    return await hf_file_exists(model.hf_gguf.repo, model.hf_gguf.file_template.format(quant=quant))


def gguf_installed(model: Model, quant: str) -> bool:
    if model.hf_gguf and model.hf_gguf.files:
        rutas = model.hf_gguf.files.get(quant)
        return bool(rutas) and all((_repo_dir(model) / r).exists() for r in rutas)
    if model.hf_gguf and model.hf_gguf.multipart:
        return _multipart_installed(model, quant)
    return _model_file(model, quant).exists()


# ---------------------------------------------------------------------------
# Piezas de concurrencia compartidas con binary_manager y ollama_manager
# ---------------------------------------------------------------------------

# Un asyncio.Lock queda atado al loop en el que alguien espera por él: se guarda uno por
# loop y por ruta, y desaparecen con su loop.
_path_locks: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, dict[str, asyncio.Lock]] = (
    weakref.WeakKeyDictionary()
)


def path_lock(path: Path) -> asyncio.Lock:
    """Lock del loop actual para `path`: dos tareas nunca escriben el mismo destino a la vez."""
    locks = _path_locks.setdefault(asyncio.get_running_loop(), {})
    return locks.setdefault(os.path.normcase(os.path.abspath(path)), asyncio.Lock())


async def run_cancellable(
    coro: Coroutine[Any, Any, Any], cancel_event: asyncio.Event | None, message: str
) -> Any:
    """Ejecuta `coro` y la corta en cuanto se active `cancel_event`, aunque esté parada.

    Comprobar el evento al llegar cada trozo no sirve si no llega ninguno. Lanza
    CancelledError(message), igual que hacía la comprobación por trozo.
    """
    if cancel_event is None:
        return await coro
    work = asyncio.ensure_future(coro)
    watch = asyncio.ensure_future(cancel_event.wait())
    try:
        await asyncio.wait({work, watch}, return_when=asyncio.FIRST_COMPLETED)
        if not work.done():
            raise asyncio.CancelledError(message)
        return work.result()
    finally:
        watch.cancel()
        if not work.done():
            work.cancel()
        # Esperar a que suelte ficheros y locks antes de volver.
        await asyncio.gather(work, watch, return_exceptions=True)


async def run_in_thread(fn: Callable[..., Any], *args: Any) -> Any:
    """`fn(stop, *args)` en un hilo. Al cancelar activa `stop` y espera a que el hilo acabe.

    Sin esa espera, el hilo seguiría con ficheros abiertos que el llamante ya da por libres
    (en Windows no se podrían ni borrar ni renombrar).
    """
    stop = threading.Event()
    task = asyncio.ensure_future(asyncio.to_thread(fn, stop, *args))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        stop.set()
        await asyncio.gather(task, return_exceptions=True)
        raise


# ---------------------------------------------------------------------------
# Descarga con reanudación e integridad
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _RemoteFile:
    """Identidad del fichero remoto. Se guarda junto al `.part` para saber de qué es."""

    size: int = 0
    etag: str = ""
    sha256: str | None = None

    def same_as(self, other: _RemoteFile) -> bool:
        if self.sha256 and other.sha256:
            return self.sha256 == other.sha256
        return self.size == other.size and self.etag == other.etag


class _RemoteChanged(Exception):
    """El servidor no sirve la continuación de lo que ya hay en el `.part`."""


def _remote_from(resp: httpx.Response) -> _RemoteFile:
    """Tamaño, ETag y sha256 de una respuesta completa (HEAD, o GET sin Range).

    HF da el sha256 en `x-linked-etag`, pero solo en la redirección de huggingface.co: la
    respuesta final es del CDN y su ETag es otro hash. Por eso se mira toda la cadena.
    """
    size = int(resp.headers.get("content-length") or 0)
    return _RemoteFile(size, resp.headers.get("etag", ""), _linked_sha256(resp))


def _linked_sha256(resp: httpx.Response) -> str | None:
    for r in (*resp.history, resp):
        value = r.headers.get("x-linked-etag", "").removeprefix("W/").strip('"').lower()
        if re.fullmatch(r"[0-9a-f]{64}", value):
            return value
    return None


def _is_transient(err: Exception) -> bool:
    """Errores que merece la pena reintentar: red, 5xx, 408 y 429."""
    if isinstance(err, httpx.HTTPStatusError):
        code = err.response.status_code
        return code >= 500 or code in (408, 429)
    return isinstance(err, (httpx.TransportError, _RemoteChanged))


class _Retries:
    """Cuenta fallos seguidos y espera con backoff exponencial entre ellos."""

    def __init__(self, label: str, progress: ProgressCb, meta: dict) -> None:
        self.label, self.progress, self.meta = label, progress, meta
        self.failures = 0

    async def wait(self, err: Exception) -> None:
        """Espera antes del siguiente intento, o lanza RuntimeError si no quedan."""
        self.failures += 1
        reason = str(err) or type(err).__name__  # los timeouts de httpx no traen texto
        if self.failures >= _MAX_DL_RETRIES:
            raise RuntimeError(
                f"Could not download {self.label} after {self.failures} attempts: {reason}. "
                "Anything already downloaded is kept and will be resumed next time."
            ) from err
        delay = min(_DL_BACKOFF_BASE * 2 ** (self.failures - 1), _DL_BACKOFF_MAX)
        logger.warning(
            f"Descarga de {self.label} falló ({self.failures}/{_MAX_DL_RETRIES}): "
            f"{reason}. Reintento en {delay:.0f}s"
        )
        if self.progress:
            await self.progress(
                {
                    "phase": "model.retry",
                    "attempt": self.failures,
                    "max": _MAX_DL_RETRIES,
                    "delay": delay,
                    **self.meta,
                }
            )
        await asyncio.sleep(delay)


def _file_size(path: Path) -> int:
    return path.stat().st_size if path.exists() else 0


def _part_meta_path(part: Path) -> Path:
    return part.with_name(part.name + ".meta")


def _read_part_meta(part: Path) -> _RemoteFile | None:
    try:
        return _RemoteFile(**json.loads(_part_meta_path(part).read_text("utf-8")))
    except (OSError, ValueError, TypeError):
        return None


def _write_part_meta(part: Path, remote: _RemoteFile) -> None:
    _part_meta_path(part).write_text(json.dumps(asdict(remote)), "utf-8")


def _discard_part(part: Path) -> None:
    part.unlink(missing_ok=True)
    _part_meta_path(part).unlink(missing_ok=True)


def _part_is_usable(part: Path, remote: _RemoteFile) -> bool:
    """¿El `.part` que hay en disco es de este mismo fichero remoto?"""
    size = _file_size(part)
    if remote.size and size > remote.size:
        return False
    saved = _read_part_meta(part)
    if saved is not None:
        return saved.same_as(remote)
    # `.part` de una versión anterior, sin identidad: solo si el sha256 final lo va a
    # comprobar, o si ya tiene el tamaño exacto.
    return remote.sha256 is not None or (remote.size > 0 and size == remote.size)


def _sha256_file(stop: threading.Event, path: Path) -> str:
    hasher = hashlib.sha256()
    with open(path, "rb") as f:
        while not stop.is_set() and (chunk := f.read(4 * 1024 * 1024)):
            hasher.update(chunk)
    return hasher.hexdigest()


async def _head_with_retries(
    client: httpx.AsyncClient, url: str, retries: _Retries, not_found_msg: str | None
) -> _RemoteFile:
    while True:
        try:
            head = await client.head(url)
            # 401/403/404 = archivo inexistente en HF: permanente, no se reintenta.
            if head.status_code in (401, 403, 404):
                raise RuntimeError(
                    not_found_msg
                    or f"{retries.label} unavailable (HTTP {head.status_code}) at {url}"
                )
            head.raise_for_status()
            return _remote_from(head)
        except httpx.HTTPError as e:
            if not _is_transient(e):
                raise RuntimeError(f"Could not reach {url}: {e}") from e
            await retries.wait(e)


async def _fetch_into_part(
    client: httpx.AsyncClient,
    url: str,
    part: Path,
    remote: _RemoteFile,
    on_bytes: Callable[[int, int], Awaitable[None]],
) -> _RemoteFile:
    """Un intento de GET, continuando el `.part` si lo hay. Devuelve la identidad servida."""
    have = _file_size(part)
    headers = {}
    if have:
        headers["Range"] = f"bytes={have}-"
        if remote.etag and not remote.etag.startswith("W/"):
            headers["If-Range"] = remote.etag

    async with client.stream("GET", url, headers=headers) as resp:
        if resp.status_code == 416:
            raise _RemoteChanged("the server rejected the resume position")
        resp.raise_for_status()
        if resp.status_code == 206:
            # El CDN de HF ignora If-Range (responde 206 aunque el ETag no case), así que
            # la identidad y la posición se comprueban también aquí.
            sha, etag = _linked_sha256(resp), resp.headers.get("etag", "")
            if sha and remote.sha256:
                changed = sha != remote.sha256
            else:
                changed = bool(etag and remote.etag) and etag != remote.etag
            start = re.match(r"bytes (\d+)-", resp.headers.get("content-range", ""))
            if changed or not start or int(start.group(1)) != have:
                raise _RemoteChanged("the remote file changed during the download")
        else:
            # 200: llega entero desde el principio. Si no es el del HEAD, manda este, salvo
            # que eso supusiera perder el sha256 con el que comprobarlo.
            have = 0
            served = _remote_from(resp)
            keeps_sha = served.sha256 or not remote.sha256
            if served.size and keeps_sha and not served.same_as(remote):
                remote = served
            _discard_part(part)
        _write_part_meta(part, remote)
        with open(part, "ab") as f:
            # Sin chunk_size: httpx acumularía hasta 1 MB que se perdería en cada corte.
            async for chunk in resp.aiter_bytes():
                f.write(chunk)
                have += len(chunk)
                await on_bytes(have, remote.size)
    return remote


async def _download_resilient(
    url: str,
    target: Path,
    progress: ProgressCb = None,
    cancel_event: asyncio.Event | None = None,
    *,
    label: str,
    progress_meta: dict | None = None,
    not_found_msg: str | None = None,
) -> Path:
    """Descarga `url` → `target` con reintentos+backoff, reanudación e integridad.

    Núcleo compartido por todos los `ensure_*`. Idempotente (si `target` existe, no hace
    nada). El `.part` se conserva al cancelar y ante cualquier error de red; solo se borra
    si no corresponde al fichero remoto. `progress_meta` se mezcla en los eventos (p.ej. el
    id del modelo); `not_found_msg` personaliza el error de 401/403/404.
    """
    if target.exists():
        return target
    return await run_cancellable(
        _download_locked(url, target, progress, label, progress_meta or {}, not_found_msg),
        cancel_event,
        f"Download of {target.name} cancelled by the user",
    )


async def _download_locked(
    url: str,
    target: Path,
    progress: ProgressCb,
    label: str,
    meta: dict,
    not_found_msg: str | None,
) -> Path:
    async with path_lock(target):
        if target.exists():  # lo bajó otra tarea mientras esperábamos el lock
            return target
        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_suffix(target.suffix + ".part")
        # identity: con gzip, content-length y los offsets de Range no serían los del fichero.
        async with httpx.AsyncClient(
            timeout=_DL_TIMEOUT, follow_redirects=True, headers={"Accept-Encoding": "identity"}
        ) as client:
            remote = await _download_part(client, url, part, progress, label, meta, not_found_msg)
        await _verify_part(part, remote, target.name, progress, meta)
        os.replace(part, target)
        _part_meta_path(part).unlink(missing_ok=True)
        if progress:
            await progress({"phase": "model.ready", "path": str(target), **meta})
        return target


async def _download_part(
    client: httpx.AsyncClient,
    url: str,
    part: Path,
    progress: ProgressCb,
    label: str,
    meta: dict,
    not_found_msg: str | None,
) -> _RemoteFile:
    """Deja el `.part` completo, con los reintentos que hagan falta."""
    retries = _Retries(label, progress, meta)
    remote = await _head_with_retries(client, url, retries, not_found_msg)
    retries.failures = 0
    if part.exists() and not _part_is_usable(part, remote):
        _discard_part(part)

    last_pct = -1.0

    async def on_bytes(done: int, total: int) -> None:
        nonlocal last_pct
        if not (progress and total):
            return
        pct = round(done / total * 100, 1)
        if 0 <= pct - last_pct < 0.5:  # si retrocede (empezó de cero) también se avisa
            return
        last_pct = pct
        event = {"phase": "model.download", "downloaded": done, "size": total, "pct": pct}
        await progress({**event, **meta})

    if progress:
        name = part.name.removesuffix(".part")
        event = {"phase": "model.download", "name": name, "size": remote.size}
        await progress({**event, "downloaded": 0, "pct": 0, **meta})

    # Máximo alcanzado: solo cuenta como avance superarlo. Si no, un servidor que ignora
    # Range y corta siempre en el mismo punto nos tendría reintentando sin fin.
    best = _file_size(part)
    while not (remote.size and _file_size(part) == remote.size):
        try:
            remote = await _fetch_into_part(client, url, part, remote, on_bytes)
            size = _file_size(part)
            if not remote.size or size == remote.size:
                break
            if size > remote.size:
                _discard_part(part)
            raise httpx.RemoteProtocolError(f"incomplete download: {size}/{remote.size} bytes")
        except (httpx.HTTPError, _RemoteChanged) as e:
            if not _is_transient(e):
                code = e.response.status_code if isinstance(e, httpx.HTTPStatusError) else None
                reason = f"HTTP {code}" if code else str(e)
                raise RuntimeError(f"Download of {label} failed with {reason}") from e
            if _file_size(part) > best:
                best = _file_size(part)
                retries.failures = 0
            await retries.wait(e)
            if isinstance(e, _RemoteChanged):
                _discard_part(part)
                remote = await _head_with_retries(client, url, retries, not_found_msg)
    return remote


async def _verify_part(
    part: Path, remote: _RemoteFile, name: str, progress: ProgressCb, meta: dict
) -> None:
    """Comprueba el sha256 que publica HF. Sin él, queda la comprobación del tamaño."""
    if not remote.sha256:
        return
    if progress:
        event = {"phase": "model.verify", "downloaded": remote.size, "size": remote.size}
        await progress({**event, "pct": 100, **meta})
    actual = await run_in_thread(_sha256_file, part)
    if actual != remote.sha256:
        _discard_part(part)
        raise RuntimeError(
            f"SHA-256 checksum mismatch for {name}: expected {remote.sha256}, got {actual}. "
            "The corrupt download was deleted; please try again."
        )
    logger.info(f"Checksum verificado para {name}: sha256:{actual}")


async def _ensure_gguf_multipart(
    model: Model, quant: str, progress: ProgressCb, cancel_event: asyncio.Event | None
) -> Path:
    """Descarga TODOS los shards de un GGUF multi-parte y devuelve el path de la shard 1
    (llama.cpp carga las hermanas del mismo directorio automáticamente)."""
    if _multipart_installed(model, quant):
        return _cached_shard1(model, quant)  # type: ignore[return-value]
    repo = model.hf_gguf.repo
    base = _shard_base(model, quant)
    if progress:
        await progress(
            {"phase": "model.lookup", "model": model.id, "quant": quant, "multipart": True}
        )
    shards = await _fetch_shard_files(repo, base)
    if not shards:
        raise RuntimeError(
            f"No {quant} shards found for {model.id} in {repo}. "
            f"Try another quant or check the catalog."
        )
    repo_dir = _repo_dir(model)
    logger.info(f"Descargando {len(shards)} shards de {model.id} {quant}")
    for idx, rf in enumerate(shards, 1):
        await _download_resilient(
            f"https://huggingface.co/{repo}/resolve/main/{rf}",
            repo_dir / rf,  # preserva el subdir → los shards quedan juntos
            progress,
            cancel_event,
            label=f"shard {idx}/{len(shards)} of {model.id} {quant}",
            progress_meta={"model": model.id, "shard": idx, "shards": len(shards)},
        )
    return repo_dir / shards[0]


async def _ensure_listed(
    model: Model, quant: str, progress: ProgressCb, cancel_event: asyncio.Event | None
) -> Path:
    """Descarga una versión cuyos ficheros se conocen por su nombre (modelos de Hugging Face)."""
    repo = model.hf_gguf.repo
    rutas = model.hf_gguf.files.get(quant)
    if not rutas:
        raise RuntimeError(
            f"Quantization {quant} is not available for {model.id} in {repo}. "
            f"Quantizations available in the repo: {', '.join(model.hf_gguf.files)}."
        )
    if progress:
        await progress({"phase": "model.lookup", "model": model.id, "quant": quant})
    for i, ruta in enumerate(rutas, 1):
        destino = _repo_dir(model) / ruta
        if destino.exists():
            continue
        partes = {"shard": i, "shards": len(rutas)} if len(rutas) > 1 else {}
        await _download_resilient(
            f"https://huggingface.co/{repo}/resolve/main/{quote(ruta)}",
            destino,
            progress,
            cancel_event,
            label=f"GGUF {quant} of {model.id}" + (f" ({i}/{len(rutas)})" if partes else ""),
            progress_meta={"model": model.id, **partes},
        )
    return _model_file(model, quant)


async def ensure_gguf(
    model: Model,
    quant: str,
    progress: ProgressCb = None,
    cancel_event: asyncio.Event | None = None,
) -> Path:
    """Descarga el GGUF si no existe localmente. Devuelve la ruta absoluta.

    Resiliente: reintentos con backoff y reanudación vía Range (ver `_download_resilient`).
    Si el modelo es multi-parte (`hf_gguf.multipart`), descarga todos los shards.
    """
    if not model.hf_gguf:
        raise RuntimeError(f"Model {model.id} has no HF GGUF source configured in the catalog")
    if model.hf_gguf.files:
        return await _ensure_listed(model, quant, progress, cancel_event)
    if model.hf_gguf.multipart:
        return await _ensure_gguf_multipart(model, quant, progress, cancel_event)
    target = _model_file(model, quant)
    if target.exists():
        return target
    repo = model.hf_gguf.repo
    url = f"https://huggingface.co/{repo}/resolve/main/{target.name}"
    logger.info(f"Descargando GGUF: {url}")
    if progress:
        await progress({"phase": "model.lookup", "model": model.id, "quant": quant, "url": url})
    not_found = f"Quantization {quant} is not available for {model.id} in {repo}."
    try:
        return await _download_resilient(
            url,
            target,
            progress,
            cancel_event,
            label=f"GGUF {quant} of {model.id}",
            progress_meta={"model": model.id},
            not_found_msg=not_found,
        )
    except RuntimeError as e:
        # Solo el caso "no existe ese quant" (no errores de red/disco): enriquece el
        # mensaje listando las cuantizaciones REALES del repo en vez de adivinar.
        if not_found not in str(e):
            raise
        quants = await available_quants(model)
        if quants:
            alts = ", ".join(q for q in quants if q != quant) or "no others"
            hint = f" Quantizations available in the repo: {alts}."
        else:
            hint = " Use Models → Local to point to your own GGUF."
        raise RuntimeError(not_found + hint) from e


# ---------------------------------------------------------------------------
# Modelos single-file (imagen: SD1.x/SDXL/SD-Turbo) y archivos auxiliares (FLUX:
# diffusion-model + vae + clip_l/clip_g + t5xxl). Mismo patrón que ensure_mmproj:
# un archivo extra que vive junto al modelo en el mismo repo HF.
# ---------------------------------------------------------------------------


def single_file_path(model: Model) -> Path | None:
    """Ruta local del checkpoint único (`hf_gguf.file`), o None si no aplica.

    Para modelos de imagen single-file (SD-Turbo, SD1.5) el catálogo trae `file` con el
    nombre exacto (sin {quant}); model_manager lo descarga tal cual.
    """
    if not (model.hf_gguf and model.hf_gguf.file):
        return None
    return _repo_dir(model) / model.hf_gguf.file


def single_file_installed(model: Model) -> bool:
    p = single_file_path(model)
    return bool(p and p.exists())


async def ensure_single_file(
    model: Model,
    progress: ProgressCb = None,
    cancel_event: asyncio.Event | None = None,
) -> Path | None:
    """Descarga el checkpoint único (`hf_gguf.file`) del repo. None si no aplica."""
    target = single_file_path(model)
    if target is None:
        return None
    if target.exists():
        return target
    repo = model.hf_gguf.repo
    fn = model.hf_gguf.file
    url = f"https://huggingface.co/{repo}/resolve/main/{fn}"
    logger.info(f"Descargando checkpoint de imagen: {url}")
    if progress:
        await progress({"phase": "model.lookup", "model": model.id, "file": fn, "url": url})
    return await _download_resilient(
        url,
        target,
        progress,
        cancel_event,
        label=f"checkpoint of {model.id}",
        progress_meta={"model": model.id, "kind": "checkpoint"},
        not_found_msg=f"Checkpoint {fn} is not available for {model.id} in {repo}.",
    )


def _aux_source(model: Model, kind: str) -> tuple[str, str] | None:
    """(repo, fichero) de un auxiliar declarado en hf_gguf (ver HfGguf.aux_files), o None."""
    declarado = model.hf_gguf.aux_files.get(kind) if model.hf_gguf else None
    if not declarado:
        return None
    repo, sep, fn = declarado.partition(":")
    return (repo, fn) if sep else (model.hf_gguf.repo, declarado)


def aux_path(model: Model, kind: str) -> Path | None:
    """Ruta local de un archivo auxiliar (vae/clip_l/clip_g/t5xxl/llm/diffusion_model), o None.

    Va en la carpeta de su repo: dos modelos con el mismo encoder no lo bajan dos veces.
    """
    source = _aux_source(model, kind)
    return _dir_of(source[0]) / source[1] if source else None


def aux_installed(model: Model, kind: str) -> bool:
    p = aux_path(model, kind)
    return bool(p and p.exists())


async def ensure_aux(
    model: Model,
    kind: str,
    progress: ProgressCb = None,
    cancel_event: asyncio.Event | None = None,
) -> Path | None:
    """Descarga un archivo auxiliar de difusión de su repo HF. None si no está declarado.

    Generaliza ensure_mmproj a los auxiliares de sd.cpp: diffusion-model, VAE y encoders.
    """
    target = aux_path(model, kind)
    if target is None:
        return None
    if target.exists():
        return target
    repo, fn = _aux_source(model, kind)
    url = f"https://huggingface.co/{repo}/resolve/main/{fn}"
    logger.info(f"Descargando auxiliar {kind}: {url}")
    if progress:
        await progress({"phase": "model.lookup", "model": model.id, "aux": kind, "url": url})
    return await _download_resilient(
        url,
        target,
        progress,
        cancel_event,
        label=f"{kind} of {model.id}",
        progress_meta={"model": model.id, "kind": kind},
        not_found_msg=f"Auxiliary file {fn} ({kind}) is not available for {model.id} in {repo}.",
    )


async def ensure_all_aux(
    model: Model,
    progress: ProgressCb = None,
    cancel_event: asyncio.Event | None = None,
) -> dict[str, Path]:
    """Descarga TODOS los auxiliares declarados del modelo. Devuelve kind→ruta local."""
    out: dict[str, Path] = {}
    if not model.hf_gguf:
        return out
    for kind in model.hf_gguf.aux_files:
        p = await ensure_aux(model, kind, progress, cancel_event)
        if p:
            out[kind] = p
    return out


def mmproj_path(model: Model) -> Path | None:
    """Ruta local del projector multimodal (mmproj), o None si el modelo no es de visión."""
    if not (model.hf_gguf and model.hf_gguf.mmproj):
        return None
    return _repo_dir(model) / model.hf_gguf.mmproj


def mmproj_installed(model: Model) -> bool:
    p = mmproj_path(model)
    return bool(p and p.exists())


async def ensure_mmproj(
    model: Model,
    progress: ProgressCb = None,
    cancel_event: asyncio.Event | None = None,
) -> Path | None:
    """Descarga el mmproj (projector de visión) del mismo repo GGUF. None si no aplica.

    El mmproj es un GGUF aparte (encoder de imagen) que llama-server carga con
    `--mmproj` para habilitar entrada multimodal. Vive junto al modelo en el repo.
    """
    target = mmproj_path(model)
    if target is None:
        return None
    if target.exists():
        return target
    repo = model.hf_gguf.repo
    fn = model.hf_gguf.mmproj
    url = f"https://huggingface.co/{repo}/resolve/main/{quote(fn)}"
    logger.info(f"Descargando mmproj: {url}")
    if progress:
        await progress({"phase": "model.lookup", "model": model.id, "mmproj": fn, "url": url})
    return await _download_resilient(
        url,
        target,
        progress,
        cancel_event,
        label=f"mmproj of {model.id}",
        progress_meta={"model": model.id, "kind": "mmproj"},
    )
