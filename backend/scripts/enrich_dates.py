"""Rellena `released` (AAAA-MM) en data/models.json con la fecha de creación del repo en HF.

La fecha es la del repo original (`hf_repo`) o, si no está, la del GGUF. Idempotente: solo
rellena los que faltan. Ejecútalo después de merge_models.py.

  python scripts/enrich_dates.py
"""

from __future__ import annotations

import json
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

DATA = Path(__file__).resolve().parent.parent / "data" / "models.json"


def fecha(repo: str) -> str | None:
    url = f"https://huggingface.co/api/models/{repo}?expand[]=createdAt"
    req = urllib.request.Request(url, headers={"User-Agent": "inferbench-enrich"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)["createdAt"][:7]
    except (OSError, KeyError, ValueError) as e:
        print(f"{repo}: {e}", file=sys.stderr)
        return None


def de_modelo(m: dict[str, Any]) -> str | None:
    repos = (m.get("hf_repo"), (m.get("hf_gguf") or {}).get("repo"))
    return next((f for r in repos if r and (f := fecha(r))), None)


def main() -> None:
    modelos = json.loads(DATA.read_text(encoding="utf-8"))
    faltan = [m for m in modelos if not m.get("released")]
    with ThreadPoolExecutor(8) as pool:
        for m, f in zip(faltan, pool.map(de_modelo, faltan)):
            if f:
                m["released"] = f
    texto = json.dumps(modelos, indent=2, ensure_ascii=False) + "\n"
    DATA.write_text(texto, encoding="utf-8", newline="\n")
    sin = [m["id"] for m in modelos if not m.get("released")]
    print(f"Fechados: {len(faltan) - len(sin)} | Sin fecha: {sin}")


if __name__ == "__main__":
    main()
