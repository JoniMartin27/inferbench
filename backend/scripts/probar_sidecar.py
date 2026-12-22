"""Prueba el ejecutable empaquetado: lo que solo puede fallar DENTRO del binario.

La batería corre con Python normal y no ve estos fallos: el scorer de código relanza el propio
ejecutable, y ahí la biblioteca estándar sale de un sitio distinto. Uso, desde `backend/`:

    uv run python scripts/probar_sidecar.py dist/inferbench-backend.exe
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import psutil  # noqa: E402

from core.bench import code_exec  # noqa: E402

STDLIB = (
    "bisect collections copy dataclasses datetime decimal enum fractions functools heapq "
    "itertools json math operator random re statistics string textwrap typing unittest"
).split()

# nombre: (código, tests, nota esperada)
CASOS = {
    "biblioteca estándar": (
        f"import {', '.join(STDLIB)}\ndef f(n): return n * 2",
        ["f(2) == 4"],
        100,
    ),
    "unittest": (
        "from __future__ import annotations\nimport unittest\n"
        "class T(unittest.TestCase):\n    def test_a(self): pass\n"
        "unittest.main(exit=False)\ndef f(n): return n",
        ["f(1) == 1"],
        100,
    ),
    "a medias": ("def f(n): return 4", ["f(2) == 4", "f(3) == 6"], 50),
    "unicode": ("def f(n):\n    print('ñ → 日本')\n    return n", ["f(1) == 1"], 100),
    "procesos": ("import os\ndef f(n):\n    os.system('echo')\n    return n", ["f(1) == 1"], 0),
    "red": ("import _socket\ndef f(n): return n", ["f(1) == 1"], 0),
    "bucle infinito": ("while True: pass", ["True"], 0),
}


async def _probar_scorer() -> list[str]:
    async def caso(nombre, codigo, tests, esperada):
        nota = await code_exec._quality_code(codigo, [f"assert {t}" for t in tests], timeout=20)
        return None if nota == esperada else f"scorer, {nombre}: {nota} en vez de {esperada}"

    return [f for f in [await caso(n, *c) for n, c in CASOS.items()] if f]


def _probar_servidor(exe: str) -> list[str]:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        puerto = s.getsockname()[1]
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as td:
        env = {
            **os.environ,
            "INFERBENCH_PORT": str(puerto),
            "INFERBENCH_DB_PATH": str(Path(td) / "prueba.sqlite"),
        }
        proc = subprocess.Popen(
            [exe], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        )
        try:
            limite = time.monotonic() + 60
            while True:
                try:
                    url = f"http://127.0.0.1:{puerto}/api/modules"
                    with urllib.request.urlopen(url, timeout=5) as r:
                        modulos = json.load(r)
                    return [] if len(modulos) > 5 else [f"servidor: faltan módulos: {modulos}"]
                except OSError as e:
                    if proc.poll() is not None or time.monotonic() > limite:
                        return [f"servidor: no responde: {e}"]
                    time.sleep(0.5)
        finally:
            for p in (*psutil.Process(proc.pid).children(recursive=True), proc):
                p.kill()
            proc.wait()


def main() -> int:
    exe = str(Path(sys.argv[1]).resolve())
    fallos = _probar_servidor(exe)
    # Lo mismo que ve el scorer cuando corre dentro del binario.
    sys.frozen, sys.executable = True, exe  # type: ignore[attr-defined]
    fallos += asyncio.run(_probar_scorer())
    for f in fallos:
        print("FALLO", f)
    print("sidecar OK" if not fallos else f"{len(fallos)} fallos")
    return 1 if fallos else 0


if __name__ == "__main__":
    sys.exit(main())
