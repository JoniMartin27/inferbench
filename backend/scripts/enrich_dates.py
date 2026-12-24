"""Rellena `released` (AAAA-MM) en data/models.json con la fecha de publicación en HF.

Es la de creación del repo original (`hf_repo`). Pero hay repos creados en privado semanas antes
de publicarse (Ministral 3: octubre, publicado el 2 de diciembre): si el GGUF es de los
`MARGEN_MESES` siguientes, manda el suyo, que sale con los pesos ya públicos. Idempotente: solo
rellena los que faltan. Ejecútalo después de merge_models.py.

  python scripts/enrich_dates.py
"""

from __future__ import annotations

import json
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

MARGEN_MESES = 2
INTENTOS = 5
DATA = Path(__file__).resolve().parent.parent / "data" / "models.json"


def fecha(repo: str) -> str | None:
    url = f"https://huggingface.co/api/models/{repo}?expand[]=createdAt"
    req = urllib.request.Request(url, headers={"User-Agent": "inferbench-enrich"})
    for intento in range(INTENTOS):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)["createdAt"][:7]
        except urllib.error.HTTPError as e:
            if e.code != 429 or intento == INTENTOS - 1:
                print(f"{repo}: {e}", file=sys.stderr)
                if e.code in (401, 403, 404):
                    return None
                raise  # sin una de las dos fechas saldría otra: mejor no escribir nada
            time.sleep(30 * (intento + 1))
    return None


def meses(aaaa_mm: str) -> int:
    return int(aaaa_mm[:4]) * 12 + int(aaaa_mm[5:])


def publicado(original: str | None, gguf: str | None) -> str | None:
    if original and gguf and 0 < meses(gguf) - meses(original) <= MARGEN_MESES:
        return gguf
    return original or gguf


def de_modelo(m: dict[str, Any]) -> str | None:
    repos = (m.get("hf_repo"), (m.get("hf_gguf") or {}).get("repo"))
    return publicado(*(fecha(r) if r else None for r in repos))


def main() -> None:
    modelos = json.loads(DATA.read_text(encoding="utf-8"))
    faltan = [m for m in modelos if not m.get("released")]
    with ThreadPoolExecutor(6) as pool:
        for m, f in zip(faltan, pool.map(de_modelo, faltan)):
            if f:
                m["released"] = f
    texto = json.dumps(modelos, indent=2, ensure_ascii=False) + "\n"
    DATA.write_text(texto, encoding="utf-8", newline="\n")
    sin = [m["id"] for m in modelos if not m.get("released")]
    print(f"Fechados: {len(faltan) - len(sin)} | Sin fecha: {sin}")


if __name__ == "__main__":
    main()
