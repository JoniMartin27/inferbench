"""Verifica candidatos contra Hugging Face y saca su ficha de los propios ficheros.

  python scripts/verify_models.py scripts/candidates-2026-12.json > nuevos.json
  python scripts/merge_models.py nuevos.json

No inventa datos. Del candidato solo salen el nombre, la familia, las etiquetas y dónde buscar;
los parámetros, la arquitectura, los expertos, el contexto y la KV-cache se leen de la cabecera
del GGUF (los primeros MB, por Range) y de la API de HF. Si algo no cuadra, el candidato cae.

Candidato: {"id", "name", "family", "tags", "gguf": ["repo", …], "ollama_tag"?}
De los repos de `gguf` se queda el que más cuantizaciones publica (a igualdad, el primero).
Si ninguno trae el Q4_K_M, se usa el primero que se pueda leer con las versiones que publique.
"""

from __future__ import annotations

import asyncio
import concurrent.futures as cf
import json
import os
import re
import struct
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from core import gguf_reader, hf_hub  # noqa: E402
from core.compat import QUANT_FACTOR  # noqa: E402
from core.optimizer import ENGINE_QUANTS  # noqa: E402

HF = "https://huggingface.co"
OLLAMA = "https://registry.ollama.ai/v2/library"
QUANTS = ENGINE_QUANTS["llamacpp"]
_FICHERO = re.compile(rf"(.+[-.])({'|'.join(QUANTS)})(-\d{{5}}-of-\d{{5}})?\.gguf")
# La cabecera lleva el vocabulario entero: con 250.000 tokens pasa de 8 MB.
RANGOS_MB = (12, 32)


class Descartado(Exception):
    """El candidato no se puede verificar, con el motivo."""


def pedir(url: str, *, metodo: str = "GET", cabeceras: dict[str, str] | None = None) -> bytes:
    for intento in range(4):
        req = urllib.request.Request(
            url, method=metodo, headers={"User-Agent": "inferbench-verify", **(cabeceras or {})}
        )
        try:
            with urllib.request.urlopen(req, timeout=40) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 429 and e.code < 500:
                raise Descartado(f"HTTP {e.code} en {url}") from e
        except OSError:
            pass
        time.sleep(2**intento)
    raise Descartado(f"sin respuesta de {url}")


def leer_repo(repo: str) -> dict[str, Any]:
    """Cuantizaciones, proyectores y datos generales de un repo GGUF."""
    datos = json.loads(pedir(f"{HF}/api/models/{repo}?blobs=true"))
    ficheros = {s["rfilename"]: s.get("size") or 0 for s in datos.get("siblings", [])}
    enteros: dict[str, tuple[str, str, int]] = {}
    partidos: dict[str, tuple[str, str, int]] = {}
    for ruta, tamano in sorted(ficheros.items()):
        nombre = ruta.rsplit("/", 1)[-1]
        m = _FICHERO.fullmatch(nombre)
        # mmproj es el proyector; mtp y dflash, borradores para decodificación especulativa.
        if not m or re.match(r"(?i)(mmproj|mtp|dflash|eagle)", nombre):
            continue
        plantilla, quant, trozo = f"{m[1]}{{quant}}.gguf", m[2], m[3]
        if trozo:
            partidos.setdefault(quant, (plantilla, ruta, tamano))
        elif "/" not in ruta:
            enteros[quant] = (plantilla, ruta, tamano)
    return {
        "repo": repo,
        "enteros": enteros,
        "partidos": partidos,
        "versiones": {v.quant: v for v in hf_hub.versions_of(ficheros)},
        "mmproj": [f for f in ficheros if re.match(r"(?i)mmproj.*\.gguf$", f)],
        "params": (datos.get("gguf") or {}).get("total"),
        "card": datos.get("cardData") or {},
        "creado": datos["createdAt"],
        "fecha": datos["lastModified"],
    }


def leer_cabecera(repo: str, ruta: str) -> tuple[dict[str, Any], dict[str, int]]:
    """Metadatos y número de parámetros de cada tensor de un GGUF, bajando solo su cabecera."""
    for mb in RANGOS_MB:
        fin = mb * 1024 * 1024 - 1
        trozo = pedir(f"{HF}/{repo}/resolve/main/{ruta}", cabeceras={"Range": f"bytes=0-{fin}"})
        try:
            tensores = gguf_reader.tensor_sizes(trozo)
        except (struct.error, IndexError, ValueError):
            continue  # la cabecera no cabe en este rango
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / "cabecera.gguf"
            f.write_bytes(trozo)
            return gguf_reader.read_gguf_metadata(f, max_header_bytes=len(trozo)), tensores
    raise Descartado(f"cabecera de más de {RANGOS_MB[-1]} MB en {repo}")


def build_en_fecha(fecha: str) -> int:
    """Build de llama.cpp que había en esa fecha: su número es el de commits hasta entonces."""
    url = "https://api.github.com/repos/ggml-org/llama.cpp/commits?per_page=1"
    # Sin GITHUB_TOKEN, GitHub solo deja 60 consultas por hora.
    token = os.environ.get("GITHUB_TOKEN")
    req = urllib.request.Request(
        f"{url}&until={fecha}",
        headers={
            "User-Agent": "inferbench-verify",
            **({"Authorization": f"Bearer {token}"} if token else {}),
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            m = re.search(r'[?&]page=(\d+)[^>]*>; rel="last"', r.headers.get("Link", ""))
    except OSError as e:
        raise Descartado(f"GitHub no da la build de {fecha}: {e}") from e
    if not m:
        raise Descartado(f"GitHub no da la build de {fecha}")
    return int(m[1])


# Cuánto más vieja que el propio repo puede ser la build que dice su README. Más es una errata:
# Nemotron 3 Super (2026) dice estar hecho con una de 2024.
MARGEN_BUILDS = 500


def build_minima(r: dict[str, Any]) -> int:
    """Build con la que se hizo el GGUF: la que dice su README o, si no, la de su fecha."""
    readme = pedir(f"{HF}/{r['repo']}/raw/main/README.md").decode("utf-8", errors="replace")
    m = re.search(r"ggml-org/llama\.cpp/releases/tag/b(\d+)", readme)
    if m and int(m[1]) > build_en_fecha(r["creado"]) - MARGEN_BUILDS:
        return int(m[1])
    return build_en_fecha(r["fecha"])


def con_sus_versiones(c: dict[str, Any], motivos: list[str]) -> dict[str, Any]:
    """La ficha de un repo sin Q4_K_M: lleva apuntados los ficheros de cada versión."""
    for repo in c["gguf"]:
        try:
            m = asyncio.run(hf_hub.read(repo))
        except hf_hub.HubError as e:
            motivos.append(f"{repo}: {e}")
            continue
        datos = leer_repo(repo)
        ficha = m.model_dump(exclude_none=True, exclude={"source", "arch", "released"})
        tags = [*c["tags"], *(t for t in ("vision", "moe") if t in m.tags and t not in c["tags"])]
        ficha |= {k: c[k] for k in ("id", "name", "family")} | {"tags": tags}
        ficha["min_llamacpp"] = build_minima(datos)
        return ficha
    raise Descartado("; ".join(motivos))


def verificar(c: dict[str, Any]) -> dict[str, Any]:
    repos = []
    motivos = []
    for nombre in c["gguf"]:
        try:
            repos.append(leer_repo(nombre))
        except Descartado as e:
            motivos.append(str(e))
    # Un repo donde el Q4_K_M está partido solo sirve si no lo hay entero en otro.
    repos = [r for r in repos if "Q4_K_M" in r["enteros"] or "Q4_K_M" in r["partidos"]]
    if not repos:
        return con_sus_versiones(c, motivos)
    r = max(repos, key=lambda r: len({*r["enteros"], *r["partidos"]}))
    partido = "Q4_K_M" not in r["enteros"]
    plantilla, ruta, tamano = r["partidos" if partido else "enteros"]["Q4_K_M"]

    trozos = [ruta]
    if partido:
        # Un repo puede traer dos juegos de la misma versión, en carpetas distintas.
        if "Q4_K_M" not in r["versiones"]:
            raise Descartado("al Q4_K_M le falta algún trozo")
        trozos, tamano = r["versiones"]["Q4_K_M"].files, r["versiones"]["Q4_K_M"].size
    meta, tensores = leer_cabecera(r["repo"], trozos[0])
    for otro in trozos[1:]:
        tensores |= leer_cabecera(r["repo"], otro)[1]
    s = gguf_reader.summarize(meta)
    total = sum(tensores.values())
    if r["params"] and abs(total / r["params"] - 1) > 0.02:
        raise Descartado(
            f"los tensores suman {total / 1e9:.2f}B y HF dice {r['params'] / 1e9:.2f}B"
        )
    try:
        activos = gguf_reader.active_params(meta, tensores)
    except ValueError as e:
        raise Descartado(str(e)) from e
    # Las capas MTP no se reparten entre GPU y RAM como las demás.
    n_layer = s["n_layer"] - (meta.get(f"{s['architecture']}.nextn_predict_layers") or 0)
    params_b = round(total / 1e9, 2)
    # `compat` saca el tamaño de cada versión de `size_base_gb`. Se ajusta al peso REAL del
    # Q4_K_M cuando es mayor: quedarse corto acaba en «out of memory» al arrancar.
    base_real = tamano / 1024**3 / QUANT_FACTOR["Q4_K_M"] * 2

    base = r["card"].get("base_model")
    base = base[0] if isinstance(base, list) else base
    original = json.loads(pedir(f"{HF}/api/models/{base}")).get("cardData") or {} if base else {}
    licencia = ""
    for card in (r["card"], original):
        if licencia in ("", "other"):
            licencia = card.get("license_name") or card.get("license") or licencia
    hf_gguf: dict[str, Any] = {"repo": r["repo"], "file_template": plantilla}
    if r["partidos"] and "Q4_K_M" in r["versiones"]:
        hf_gguf["files"] = {q: v.files for q, v in r["versiones"].items() if q}
        hf_gguf["sizes"] = {q: round(v.size / 1024**3, 3) for q, v in r["versiones"].items() if q}
    tags = list(c["tags"])
    if "vision" in tags:
        # f16 antes que bf16 o f32: lo aceptan todas las gráficas y ocupa la mitad que f32.
        orden = sorted(r["mmproj"], key=lambda f: ("-f16" not in f.lower(), "bf16" in f.lower(), f))
        if not orden:
            raise Descartado("es de visión y el repo no trae mmproj")
        hf_gguf["mmproj"] = orden[0]
    elif r["mmproj"]:
        print(f"AVISO {c['id']}: el repo trae mmproj y no está puesto «vision»", file=sys.stderr)
    if activos < total and "moe" not in tags:
        tags.append("moe")

    ficha: dict[str, Any] = {
        "id": c["id"],
        "name": c["name"],
        "family": c["family"],
        "params_b": params_b,
        "active_b": round(activos / 1e9, 2),
        "is_moe": activos < total,
        "size_base_gb": round(max(params_b * 2, base_real), 1),
        "max_ctx": s["context_length"],
        "license": licencia,
        "tags": tags,
        "hf_gguf": hf_gguf,
        "n_layer": n_layer,
        "n_head": s["n_head"],
        "n_head_kv": s["n_head_kv"],
        "head_dim": s["head_dim"],
        "kv_bytes": gguf_reader.kv_bytes_per_token(meta),
        "min_llamacpp": build_minima(r),
    }
    if base:
        ficha["hf_repo"] = base
    if tag := c.get("ollama_tag"):
        nombre, _, version = tag.partition(":")
        try:
            pedir(
                f"{OLLAMA}/{nombre}/manifests/{version or 'latest'}",
                metodo="HEAD",
                cabeceras={"Accept": "application/vnd.oci.image.manifest.v1+json"},
            )
            ficha["ollama_tag"] = tag
        except Descartado:
            print(f"AVISO {c['id']}: no existe en Ollama {tag}", file=sys.stderr)
    faltan = [k for k in ("max_ctx", "n_layer", "kv_bytes") if not ficha[k]]
    if faltan:
        raise Descartado(f"la cabecera no da {faltan}")
    return ficha


def main() -> int:
    candidatos = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    buenos, malos = [], 0
    with cf.ThreadPoolExecutor(8) as ex:
        tareas = [(c, ex.submit(verificar, c)) for c in candidatos]
        for c, tarea in tareas:
            try:
                f = tarea.result()
            except Descartado as e:
                malos += 1
                print(f"FALLA {c['id']:32s} {e}", file=sys.stderr)
                continue
            buenos.append(f)
            print(
                f"OK    {f['id']:32s} {f['params_b']:>6}B activos={f['active_b']:<6} "
                f"kv={f['kv_bytes'] / 1024:.0f}KiB ctx={f['max_ctx']} b{f['min_llamacpp']} "
                f"{f['hf_gguf']['repo']}",
                file=sys.stderr,
            )
    print(f"\n{len(buenos)} verificados, {malos} descartados", file=sys.stderr)
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(buenos, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
