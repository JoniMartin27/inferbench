"""Cualquier modelo GGUF de Hugging Face: buscarlo y convertirlo en un `Model` como los del catálogo.

El catálogo (`data/models.json`) es la selección revisada a mano. Esto es todo lo demás. `resolve`
lee la lista de ficheros del repositorio y la cabecera de uno de ellos (los primeros MB, por
Range), así que los tamaños, el contexto y la KV-cache son los reales, no una estimación.

Los nombres de fichero vienen de repositorios de terceros: `_segura` descarta los que podrían
escribir fuera de la carpeta de modelos.
"""

from __future__ import annotations

import asyncio
import re
import struct
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Literal
from urllib.parse import parse_qs, quote, urlsplit

import httpx
from loguru import logger
from pydantic import BaseModel

from . import binary_manager, compat, gguf_reader, hf_store
from .hardware import detect_hardware
from .models_catalog import HfGguf, Model, load_models

HF = "https://huggingface.co"
PAGE = 30
SORTS = {
    "trending": "trendingScore",
    "downloads": "downloads",
    "newest": "createdAt",
    "likes": "likes",
}
Sort = Literal["trending", "downloads", "newest", "likes"]

_TIMEOUT = httpx.Timeout(30.0, connect=10.0)
_HEADERS = {"User-Agent": "inferbench"}
_CACHE_S = 600
_CACHE_MAX = 200
# La cabecera lleva el vocabulario entero: con 250.000 tokens pasa de 8 MB.
_RANGES = tuple(mb * 1024 * 1024 for mb in (4, 12, 32))
# Trozos de un modelo partido de los que se leen los tensores. Más no hacen falta: solo sirven
# para contar los expertos, y son peticiones.
_MAX_SHARDS = 40
# Del segundo trozo en adelante solo viene la lista de tensores.
_SHARD_RANGES = tuple(mb * 1024 * 1024 for mb in (1, 4))


class HubError(Exception):
    """No se puede usar ese repositorio. `code` es lo que traduce la interfaz."""

    def __init__(self, status_code: int, code: str, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


# --- Ficheros y versiones ----------------------------------------------------------------------

_REPO = re.compile(r"[A-Za-z0-9_][\w.-]*/[A-Za-z0-9_][\w.-]*")
_SHARD = re.compile(r"-(\d{5})-of-(\d{5})$")
_QUANT = re.compile(
    r"(?<![A-Za-z0-9])(?:UD[-_])?"
    r"(I?Q\d_K(?:_[A-Z]{1,3})?|I?Q\d_\d|IQ\d_[A-Z]{1,3}|TQ\d_0|BF16|F16|FP16|F32|MXFP4)"
    r"(?![A-Za-z0-9])",
    re.IGNORECASE,
)
# Ficheros que acompañan al modelo: proyector de visión, borradores para decodificación
# especulativa, matrices de importancia, adaptadores y vectores de control.
_EXTRA = re.compile(
    r"(?i)(^|[-_./])(mmproj|ngram|mtp|dflash|dspark|eagle\d*|draft|imatrix|lora|control[-_]?vector)"
    r"(?=[-_./]|$)"
)

# llama_ftype de llama.cpp, para los ficheros que no dicen su versión en el nombre.
_FILE_TYPES = {
    0: "F32",
    1: "F16",
    2: "Q4_0",
    3: "Q4_1",
    7: "Q8_0",
    8: "Q5_0",
    9: "Q5_1",
    10: "Q2_K",
    11: "Q3_K_S",
    12: "Q3_K_M",
    13: "Q3_K_L",
    14: "Q4_K_S",
    15: "Q4_K_M",
    16: "Q5_K_S",
    17: "Q5_K_M",
    18: "Q6_K",
    19: "IQ2_XXS",
    20: "IQ2_XS",
    21: "Q2_K_S",
    22: "IQ3_XS",
    23: "IQ3_XXS",
    24: "IQ1_S",
    25: "IQ4_NL",
    26: "IQ3_S",
    27: "IQ3_M",
    28: "IQ2_S",
    29: "IQ2_M",
    30: "IQ4_XS",
    31: "IQ1_M",
    32: "BF16",
    36: "TQ1_0",
    37: "TQ2_0",
    38: "MXFP4",
}


class _Version(BaseModel):
    quant: str
    files: list[str]
    size: int  # bytes


def _segura(ruta: str) -> bool:
    """¿Se puede guardar esa ruta de un repositorio dentro de la carpeta de modelos?"""
    partes = ruta.split("/")
    return not re.search(r'[\\:*?"<>|\x00-\x1f{}]', ruta) and all(
        p and p == p.strip() and not p.endswith(".") and p not in (".", "..") for p in partes
    )


def _parse(ruta: str) -> tuple[str, str | None, tuple[int, int] | None]:
    """(nombre del modelo, versión, (trozo, total)) según el nombre de un fichero GGUF."""
    nombre = ruta.rsplit("/", 1)[-1][: -len(".gguf")]
    trozo = None
    if m := _SHARD.search(nombre):
        trozo = (int(m[1]), int(m[2]))
        nombre = nombre[: m.start()]
    halladas = list(_QUANT.finditer(nombre))
    if not halladas:
        return nombre.lower(), None, trozo
    m = halladas[-1]
    resto = f"{nombre[: m.start()]}{nombre[m.end() :]}".strip("-_.").lower()
    quant = m[1].upper()
    return resto, "F16" if quant == "FP16" else quant, trozo


def versions_of(ficheros: dict[str, int]) -> list[_Version]:
    """Versiones publicadas en un repositorio, de más a menos grandes.

    Si guarda varios modelos distintos se queda con el que más versiones publica. Un modelo
    partido al que le falta un trozo no cuenta.
    """
    modelos: dict[str, dict[str | None, dict[tuple[int, int] | None, list[str]]]] = {}
    for ruta in sorted(ficheros):
        if not ruta.lower().endswith(".gguf") or _EXTRA.search(ruta) or not _segura(ruta):
            continue
        base, quant, trozo = _parse(ruta)
        carpeta = ruta.rpartition("/")[0]
        grupo = modelos.setdefault(base, {}).setdefault(quant, {})
        clave = (hash(carpeta), trozo[1]) if trozo else None
        grupo.setdefault(clave, []).append(ruta)

    def completa(grupo: dict[tuple[int, int] | None, list[str]]) -> list[str] | None:
        if enteros := grupo.get(None):
            return [min(enteros, key=lambda r: (r.count("/"), r))]
        for clave, trozos in grupo.items():
            if clave and len(trozos) == clave[1]:
                return trozos
        return None

    mejores: list[_Version] = []
    for versiones in modelos.values():
        con_nombre = {q: g for q, g in versiones.items() if q}
        lista = [
            _Version(quant=q or "", files=ruta, size=sum(ficheros[f] for f in ruta))
            for q, g in (con_nombre or versiones).items()
            if (ruta := completa(g))
        ]
        if (len(lista), sum(v.size for v in lista)) > (
            len(mejores),
            sum(v.size for v in mejores),
        ):
            mejores = lista
    return sorted(mejores, key=lambda v: -v.size)


def _mmproj(ficheros: dict[str, int]) -> str | None:
    """f16 antes que bf16 o f32: lo aceptan todas las gráficas y ocupa la mitad que f32."""
    lista = [
        f
        for f in ficheros
        if re.search(r"(?i)(^|[-_./])mmproj", f) and f.lower().endswith(".gguf") and _segura(f)
    ]
    return min(
        lista,
        key=lambda f: ("bf16" in f.lower(), "f16" not in f.lower(), f),
        default=None,
    )


# --- Peticiones a Hugging Face -------------------------------------------------------------------


def _error(status: int, repo: str = "") -> HubError:
    if status in (401, 403):
        return HubError(
            403,
            "gated",
            f"{repo} is private or asks you to accept its terms on Hugging Face first.",
        )
    if status == 404:
        return HubError(404, "notFound", f"{repo} does not exist on Hugging Face or is private.")
    if status == 429:
        return HubError(503, "busy", "Hugging Face is limiting requests. Try again in a minute.")
    return HubError(502, "offline", f"Hugging Face answered HTTP {status}.")


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=_TIMEOUT, follow_redirects=True)


async def _get(
    client: httpx.AsyncClient, url: str, *, repo: str = "", headers: dict[str, str] | None = None
) -> httpx.Response:
    try:
        r = await client.get(url, headers={**_HEADERS, **(headers or {})})
    except httpx.HTTPError as e:
        raise HubError(502, "offline", f"Could not reach Hugging Face: {e}") from e
    if r.status_code >= 400:
        # Sin sesión, la API contesta 401 tanto a lo privado como a lo que no existe.
        raise _error(404 if r.status_code == 401 else r.status_code, repo)
    return r


def _json(r: httpx.Response) -> Any:
    try:
        return r.json()
    except ValueError as e:  # la página de acceso de una wifi, por ejemplo
        raise HubError(502, "offline", "Hugging Face sent an unexpected answer.") from e


async def _get_start(client: httpx.AsyncClient, url: str, n: int, repo: str) -> bytes:
    """Los primeros `n` bytes. Corta aunque el servidor pase del Range y mande el fichero entero."""
    data = bytearray()
    try:
        async with client.stream(
            "GET", url, headers={**_HEADERS, "Range": f"bytes=0-{n - 1}"}
        ) as r:
            if r.status_code >= 400:
                raise _error(r.status_code, repo)
            async for trozo in r.aiter_bytes():
                data += trozo
                if len(data) >= n:
                    break
    except httpx.HTTPError as e:
        raise HubError(502, "offline", f"Could not reach Hugging Face: {e}") from e
    return bytes(data[:n])


# Leer una cabecera es trabajo de CPU sobre datos de cualquiera. De una en una y en un hilo aparte:
# varias a la vez se quitan el GIL unas a otras, y las del repositorio no gastan el pool común.
_LECTOR = ThreadPoolExecutor(1, thread_name_prefix="gguf")
_CORRUPTO = (struct.error, LookupError, TypeError, ValueError, ArithmeticError, MemoryError)


def _unreadable(repo: str) -> HubError:
    return HubError(422, "unreadable", f"The GGUF header of {repo} could not be read.")


async def _header(
    client: httpx.AsyncClient, repo: str, ruta: str, rangos: tuple[int, ...] = _RANGES
) -> tuple[dict[str, Any], dict[str, int]]:
    url = f"{HF}/{repo}/resolve/main/{quote(ruta)}"
    for n in rangos:
        data = await _get_start(client, url, n, repo)
        if data[:4] != b"GGUF":
            break
        try:
            return await asyncio.get_running_loop().run_in_executor(
                _LECTOR, gguf_reader.read_header, data
            )
        except _CORRUPTO:
            continue  # la cabecera no cabe en este rango
    raise _unreadable(repo)


# --- De un repositorio a un Model ----------------------------------------------------------------

_NOT_CHAT = re.compile(
    r"^(clip|t5|t5encoder|bert|.*-bert|nomic-bert.*|flux\d*|sd\d*|sdxl|unet|wan\d*|ltxv|qwen_image\w*"
    r"|lumina2|hunyuan-video|hidream|cosmos|auraflow|whisper|parakeet\w*|controlvector|mmproj)$",
    re.IGNORECASE,
)
_NOT_CHAT_TASKS = {
    "text-to-image",
    "image-to-image",
    "text-to-video",
    "image-to-video",
    "text-to-speech",
    "text-to-audio",
    "audio-to-audio",
    "automatic-speech-recognition",
    "feature-extraction",
    "sentence-similarity",
    "text-ranking",
    "text-classification",
    "token-classification",
    "image-feature-extraction",
}


def _name(repo: str) -> str:
    return re.sub(r"(?i)[-_.](i1[-_.])?gguf$", "", repo.split("/", 1)[1])


def _family(arch: str) -> str:
    m = re.match(r"[a-z]+(?:-[a-z]+)*", arch.lower())
    return m[0] if m else arch.lower()


def _license(card: dict[str, Any]) -> str:
    valor = card.get("license")
    if valor in (None, "", "other"):
        valor = card.get("license_name") or valor
    return valor if isinstance(valor, str) else ""


def _original(tags: list[str]) -> str | None:
    """El modelo sin comprimir, si el repo dice que es una copia comprimida suya. Un ajuste fino
    también declara `base_model`, pero ese es OTRO modelo."""
    for t in tags:
        if t.startswith("base_model:quantized:"):
            return t.split(":", 2)[2]
    return None


async def _min_build(arch: str) -> int | None:
    """Build de llama.cpp que hace falta si la instalada no conoce esa arquitectura."""
    sabe = await asyncio.to_thread(binary_manager.llamacpp_knows, arch)
    if sabe is not False:
        return None
    instalada = await asyncio.to_thread(binary_manager.llamacpp_build)
    if instalada is None:
        return None
    publicada = await binary_manager.latest_llamacpp_build()
    if publicada is not None and publicada <= instalada:
        raise HubError(
            422, "unsupported", f"No published llama.cpp version supports «{arch}» models yet."
        )
    return instalada + 1


async def resolve(repo: str) -> Model:
    """Lee el repositorio y devuelve su ficha, ya guardada para que `get_model` la encuentre."""
    modelo = await read(repo)
    await asyncio.to_thread(hf_store.save, modelo)
    return modelo


async def read(repo: str) -> Model:
    """La ficha de un repositorio, sacada de su cabecera y de sus ficheros."""
    repo = repo.strip().removeprefix(f"{HF}/").strip("/")
    if not _REPO.fullmatch(repo) or "--" in repo or ".." in repo:
        raise HubError(400, "badName", "Use the «owner/model» name shown on Hugging Face.")
    async with _client() as client:
        datos = _json(await _get(client, f"{HF}/api/models/{repo}?blobs=true", repo=repo))
        # Un repositorio renombrado contesta con su nombre nuevo.
        repo = datos.get("id") or repo
        ficheros = {s["rfilename"]: s.get("size") or 0 for s in datos.get("siblings") or []}
        versiones = versions_of(ficheros)
        if not versiones and any(_SHARD.search(f.removesuffix(".gguf")) for f in ficheros):
            raise HubError(
                422, "incomplete", f"{repo} does not publish all the parts of the model together."
            )
        if not versiones:
            raise HubError(422, "noGguf", f"{repo} has no GGUF file that llama.cpp can load.")
        # Cuantos menos trozos, menos peticiones. A igualdad, el más pequeño.
        leer = min(versiones, key=lambda v: (len(v.files), v.size))
        meta, tensores = await _header(client, repo, leer.files[0])
        resto = leer.files[1:_MAX_SHARDS]
        for _, otros in await asyncio.gather(
            *(_header(client, repo, f, _SHARD_RANGES) for f in resto)
        ):
            tensores |= otros

    try:
        modelo = await asyncio.get_running_loop().run_in_executor(
            _LECTOR, _to_model, repo, datos, versiones, leer, meta, tensores
        )
    except _CORRUPTO as e:  # campos de otro tipo o con valores imposibles
        raise _unreadable(repo) from e
    modelo.min_llamacpp = await _min_build(modelo.arch)
    return modelo


# Lo que se planifica recorre las capas una a una y multiplica lo demás: con un valor fuera de
# aquí la app se quedaría colgada cada vez que se abriera la ficha.
_LIMITES: dict[str, tuple[float, float]] = {
    "params_b": (0, 1e5),
    "active_b": (0, 1e5),
    "n_layer": (1, gguf_reader.MAX_ARRAY_POR_CAPA),
    "max_ctx": (1, 2**31),
    "n_head": (0, 2**16),
    "n_head_kv": (0, 2**16),
    "head_dim": (0, 2**20),
    "kv_bytes": (0, 2**32),
}


def _to_model(
    repo: str,
    datos: dict[str, Any],
    versiones: list[_Version],
    leer: _Version,
    meta: dict[str, Any],
    tensores: dict[str, int],
) -> Model:
    arch = str(meta.get("general.architecture") or "")
    s = gguf_reader.summarize(meta)
    if meta.get("general.type") in ("adapter", "mmproj") or not s["n_layer"]:
        raise HubError(422, "notAModel", f"{repo} is an add-on for another model.")
    if _NOT_CHAT.match(arch):
        raise HubError(422, "notChat", f"{repo} is not a text model ({arch}).")

    total = sum(tensores.values())
    if len(versiones) == 1 and not versiones[0].quant:
        versiones[0].quant = _FILE_TYPES.get(meta.get("general.file_type"), "Q4_K_M")
    versiones = [v for v in versiones if v.quant]
    try:
        activos = gguf_reader.active_params(meta, tensores)
    except ValueError:
        activos = total  # dice tener expertos y no se encuentran: se trata como denso
    card = datos.get("cardData") or {}
    tags_hf = [str(t) for t in datos.get("tags") or []]
    mmproj = _mmproj({s["rfilename"]: s.get("size") or 0 for s in datos.get("siblings") or []})
    tarea = datos.get("pipeline_tag")
    nombre = _name(repo)
    tags = [
        *(["chat"] if "conversational" in tags_hf or meta.get("tokenizer.chat_template") else []),
        *(["code"] if re.search(r"(?i)cod(e|er|ing)(?![a-z])", nombre) else []),
        *(["vision"] if mmproj else []),
        *(["moe"] if activos < total else []),
    ]
    plantilla = re.sub(r"[{}]", "", leer.files[0].rsplit("/", 1)[-1])
    halladas = list(_QUANT.finditer(plantilla))
    if halladas:
        plantilla = f"{plantilla[: halladas[-1].start(1)]}{{quant}}.gguf"
    modelo = Model(
        id=hf_store.id_of(repo),
        name=nombre,
        family=_family(arch),
        params_b=round(total / 1e9, 2 if total >= 1e9 else 3),
        active_b=round(activos / 1e9, 2 if total >= 1e9 else 3),
        is_moe=activos < total,
        size_base_gb=round(total * 2 / 1024**3, 2),
        max_ctx=s["context_length"] or 4096,
        license=_license(card),
        released=(datos.get("createdAt") or "")[:7] or None,
        tags=tags,
        hf_gguf=HfGguf(
            repo=repo,
            file_template=plantilla,
            mmproj=mmproj,
            files={v.quant: v.files for v in versiones},
            sizes={v.quant: round(v.size / 1024**3, 3) for v in versiones},
        ),
        hf_repo=_original(tags_hf),
        # Las capas MTP no se reparten entre GPU y RAM como las demás.
        n_layer=s["n_layer"] - (gguf_reader._entero(meta.get(f"{arch}.nextn_predict_layers")) or 0),
        n_head=s["n_head"],
        n_head_kv=s["n_head_kv"],
        head_dim=s["head_dim"],
        kv_bytes=s["kv_bytes"],
        source="hf",
        arch=arch,
    )
    if modelo.params_b <= 0:
        raise HubError(422, "notAModel", f"{repo} is an add-on for another model.")
    for campo, (minimo, maximo) in _LIMITES.items():
        valor = getattr(modelo, campo)
        if valor is not None and not minimo <= valor <= maximo:
            raise ValueError(f"Impossible {campo}: {valor}")
    logger.info(f"HF: {repo} → {arch}, {modelo.params_b}B, tarea={tarea}, {len(versiones)} quants")
    return modelo


# --- Buscar -----------------------------------------------------------------------------------------


class HubRow(BaseModel):
    """Un resultado. `status` es orientativo: el tamaño exacto se lee al abrir la ficha."""

    id: str  # con el que se abre su ficha
    repo: str
    name: str
    author: str
    params_b: float | None = None
    architecture: str | None = None
    downloads: int = 0
    likes: int = 0
    created: str | None = None  # AAAA-MM
    gated: bool = False
    vision: bool = False
    status: compat.CompatStatus | None = None
    size_gb: float | None = None  # de la versión con la que se ha calculado `status`


class HubPage(BaseModel):
    rows: list[HubRow]
    next: str | None = None  # cursor de la página siguiente


_cache: dict[tuple, tuple[float, HubPage]] = {}


def _size_in_name(nombre: str) -> tuple[float, float] | None:
    """(total, activos) en miles de millones según el nombre: «35B-A3B», «8x7B», «270M»."""
    m = re.search(r"(?i)(?<![a-z0-9.])(?:(\d+)x)?(\d+(?:\.\d+)?)([bm])(?![a-z0-9])", nombre)
    if not m:
        return None
    uno = float(m[2]) / (1000 if m[3].lower() == "m" else 1)
    total = uno * int(m[1] or 1)
    a = re.search(r"(?i)-a(\d+(?:\.\d+)?)b(?![a-z0-9])", nombre)
    activos = float(a[1]) if a else 2 * uno if m[1] else total
    return total, min(activos, total)


# Piezas sueltas. Si el repositorio trae además un modelo, Hugging Face ha mirado la pieza.
_PIECES = {"clip", "mmproj", "dflash", "dspark", "eagle", "eagle3", "controlvector"}


def _estimate(nombre: str, contados: int | None) -> tuple[float, float] | None:
    """Tamaño de un resultado. HF cuenta a veces el proyector o un borrador en vez del modelo:
    si no se parece a lo que dice el nombre, manda el nombre."""
    dicho = _size_in_name(nombre)
    b = (contados or 0) / 1e9
    if dicho is None:
        # Sin nada con qué contrastarlo, menos de 50 millones es casi siempre otra cosa.
        return (b, b) if b >= 0.05 else None
    total, activos = dicho
    if total / 2 <= b <= total * 2:
        return b, min(activos, b) if activos < total else b
    return total, activos


def _row(d: dict[str, Any], hw: compat.HardwareSnapshot) -> HubRow | None:
    """None si no es un modelo con el que conversar."""
    repo = d.get("id") or ""
    gguf = d.get("gguf") or {}
    arch = gguf.get("architecture")
    if not _REPO.fullmatch(repo) or "--" in repo:
        return None
    # Sin tamaños (la búsqueda no los da) solo se sabe qué ficheros hay.
    ficheros = {s["rfilename"]: 1 for s in d.get("siblings") or []}
    versiones = versions_of(ficheros)
    if not versiones:
        return None
    mmproj, contados = _mmproj(ficheros), gguf.get("total")
    if arch in _PIECES and (mmproj or arch not in ("clip", "controlvector")):
        arch = contados = None
    elif len(versiones[0].files) > 1 and (contados or 0) < 5e9:
        contados = None  # nadie parte en trozos un modelo pequeño
    if d.get("pipeline_tag") in _NOT_CHAT_TASKS or (arch and _NOT_CHAT.match(arch)):
        return None
    nombre = _name(repo)
    fila = HubRow(
        id=hf_store.id_of(repo),
        repo=repo,
        name=nombre,
        author=repo.split("/", 1)[0],
        architecture=arch,
        downloads=d.get("downloads") or 0,
        likes=d.get("likes") or 0,
        created=(d.get("createdAt") or "")[:7] or None,
        gated=bool(d.get("gated")),
        vision=mmproj is not None,
    )
    if not (tam := _estimate(nombre, contados)):
        return fila
    total, activos = tam
    fila.params_b = round(total, 2 if total >= 1 else 3)
    quants = [v.quant for v in versiones if v.quant]
    quant = "Q4_K_M" if "Q4_K_M" in quants or not quants else compat.closest_quant(quants, "Q4_K_M")
    m = Model(
        id=fila.id,
        name=nombre,
        family="",
        params_b=total,
        active_b=activos,
        is_moe=activos < total,
        size_base_gb=total * 2,
        max_ctx=gguf.get("context_length") or 4096,
    )
    opts = compat.EngineOpts(
        quant=quant, kv_cache="q8_0", context_len=4096, moe_offload=1000 if m.is_moe else None
    )
    plano = opts.model_copy(update={"moe_offload": None})
    fila.status = compat.check_compat(m, hw, plano, engine_id="llamacpp", is_api=False)
    if m.is_moe and fila.status != "ok":
        # InferBench reparte solo los expertos con la RAM cuando el modelo no cabe entero.
        fila.status = compat.check_compat(m, hw, opts, engine_id="llamacpp", is_api=False)
    fila.size_gb = round(compat.get_model_size_gb(m, quant), 1)
    return fila


def _cursor(link: str | None) -> str | None:
    m = re.search(r'<([^>]+)>;\s*rel="next"', link or "")
    return parse_qs(urlsplit(m[1]).query).get("cursor", [None])[0] if m else None


async def search(
    query: str = "",
    sort: Sort = "trending",
    cursor: str | None = None,
    min_b: float | None = None,
    max_b: float | None = None,
) -> HubPage:
    """Modelos GGUF de Hugging Face. A Hugging Face solo le llega lo que se busca."""
    clave = (query.strip().lower(), sort, cursor, min_b, max_b)
    if (hecho := _cache.get(clave)) and time.monotonic() - hecho[0] < _CACHE_S:
        return hecho[1]
    params: list[tuple[str, str]] = [
        ("filter", "gguf"),
        ("sort", SORTS[sort]),
        ("limit", str(PAGE)),
        *(
            ("expand[]", e)
            for e in (
                "gguf",
                "downloads",
                "likes",
                "gated",
                "pipeline_tag",
                "createdAt",
                "siblings",
            )
        ),
    ]
    if query.strip():
        params.append(("search", query.strip()))
    if min_b is not None or max_b is not None:
        limites = [
            f"min:{round(min_b * 1e9)}" if min_b is not None else "",
            f"max:{round(max_b * 1e9)}" if max_b is not None else "",
        ]
        params.append(("num_parameters", ",".join(x for x in limites if x)))
    if cursor:
        params.append(("cursor", cursor))
    url = str(httpx.URL(f"{HF}/api/models", params=params))
    async with _client() as client:
        r = await _get(client, url)
    hw = compat.HardwareSnapshot.from_hardware(await asyncio.to_thread(detect_hardware))
    filas = [f for d in _json(r) if (f := _row(d, hw))]
    if min_b is not None or max_b is not None:
        # HF filtra por su propia cuenta, que a veces es la de una pieza suelta.
        filas = [
            f
            for f in filas
            if f.params_b is None or (min_b or 0) <= f.params_b <= (max_b or float("inf"))
        ]
    propios = {m.hf_gguf.repo.lower(): m.id for m in load_models() if m.hf_gguf}
    for f in filas:
        # Si ya está en el catálogo se abre su ficha, que trae más datos.
        f.id = propios.get(f.repo.lower(), f.id)
    pagina = HubPage(rows=filas, next=_cursor(r.headers.get("link")))
    if len(_cache) >= _CACHE_MAX:
        _cache.pop(next(iter(_cache)))
    _cache[clave] = (time.monotonic(), pagina)
    return pagina
