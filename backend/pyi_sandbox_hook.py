"""Runtime hook de PyInstaller: modo sandbox del binario empaquetado.

El scorer de código ejecuta la respuesta del modelo en un intérprete aparte. En la app
instalada no hay ninguno: `sys.executable` es el propio backend. Este gancho corre antes que
`main.py`, así que con `--sandbox-exec <script>` el binario ejecuta ese script y termina, sin
importar la app ni abrir el puerto. La opción se define en `core/bench/code_exec.py`.
"""

import sys

if sys.argv[1:2] == ["--sandbox-exec"] and len(sys.argv) == 3:
    import os
    import traceback

    for _flujo in (sys.stdout, sys.stderr):
        if _flujo is not None:
            _flujo.reconfigure(encoding="utf-8", errors="replace")
    with open(sys.argv[2], encoding="utf-8") as _f:
        _codigo = _f.read()
    sys.argv = sys.argv[2:]  # como al ejecutar el script con Python (unittest.main() lo lee)
    _estado = 0
    try:
        exec(compile(_codigo, "candidate.py", "exec"), {"__name__": "__main__"})
    except SystemExit:
        pass
    except BaseException:
        traceback.print_exc()
        _estado = 1
    for _flujo in (sys.stdout, sys.stderr):
        if _flujo is not None:
            _flujo.flush()
    # Salida directa: sin esto seguiría con los demás ganchos y con main.py.
    os._exit(_estado)
