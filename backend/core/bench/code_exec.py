"""Scorer de código: ejecuta la respuesta del modelo contra casos de prueba, en un sandbox.

El sandbox es defensa en profundidad frente a código ALUCINADO (un `shutil.rmtree` que nadie
pidió), no una frontera de seguridad frente a alguien que busque saltárselo.
"""

from __future__ import annotations

import asyncio
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import psutil
from loguru import logger

# Congelado con PyInstaller, `sys.executable` es el propio backend y no entiende `-I script`:
# arrancaría otro servidor. El binario se relanza a sí mismo con esta opción y el gancho
# `pyi_sandbox_hook.py` ejecuta el script en vez de la app.
SANDBOX_FLAG = "--sandbox-exec"


def _extract_code(output: str) -> str:
    """Extrae el/los bloque(s) de código del output del modelo (fences markdown ```)."""
    blocks = re.findall(r"```(?:python|py)?\s*\n(.*?)```", output, re.DOTALL | re.IGNORECASE)
    if blocks:
        return "\n\n".join(b.strip() for b in blocks)
    return output  # sin fences: probar el texto crudo (la prosa dará SyntaxError → 0)


def code_exec_enabled() -> bool:
    """¿Se evalúa el prompt de código ejecutándolo? ACTIVADO por defecto (con sandbox);
    se desactiva explícitamente con INFERBENCH_CODE_EXEC ∈ {0,false,no,off}."""
    return os.environ.get("INFERBENCH_CODE_EXEC", "1").strip().lower() not in (
        "0",
        "false",
        "no",
        "off",
    )


# Preámbulo de SANDBOX que se ejecuta ANTES del código del modelo en el subproceso aislado.
# El código de un LLM puede alucinar llamadas destructivas (os.remove, shutil.rmtree) o de
# red (exfiltración). Defensa en profundidad — además de `python -I` + cwd temporal + timeout:
#   1. Límites de recursos (CPU, memoria, tamaño de fichero, sin fork) — POSIX; en Windows el
#      módulo `resource` no existe y se cae al timeout + bloqueos de abajo.
#   2. Red deshabilitada (socket neutralizado).
#   3. Syscalls destructivas de `os` neutralizadas.
#   4. Import de módulos peligrosos bloqueado (subprocess, ctypes, urllib, http, shutil…).
#   5. `open()` restringido al árbol del cwd temporal.
#   6. Un audit hook, que CPython no deja quitar una vez puesto. Los puntos 2 a 5 parchean
#      nombres y se esquivaban sin querer con `io.open`, `pathlib` u `os.open`; el hook ve
#      la operación venga por donde venga: ni escribir fuera del cwd, ni procesos, ni red.
_SANDBOX_PREAMBLE = r"""
import sys as _sys, os as _os, builtins as _bi
def _deny(*a, **k):
    raise PermissionError('operacion bloqueada en el sandbox de inferbench')
try:
    import resource as _rsrc
    _rsrc.setrlimit(_rsrc.RLIMIT_CPU, (8, 8))
    _m = 1024 * 1024 * 1024
    _rsrc.setrlimit(_rsrc.RLIMIT_AS, (_m, _m))
    _rsrc.setrlimit(_rsrc.RLIMIT_FSIZE, (8 * 1024 * 1024, 8 * 1024 * 1024))
    try:
        _rsrc.setrlimit(_rsrc.RLIMIT_NPROC, (0, 0))
    except Exception:
        pass
except Exception:
    pass
try:
    import socket as _sock
    _sock.socket = _deny
    _sock.create_connection = _deny
    _sock.create_server = _deny
except Exception:
    pass
for _n in ('system','popen','remove','unlink','rmdir','removedirs','rename','replace',
          'startfile','execv','execve','execvp','spawnv','spawnl','kill','chmod','chown',
          'truncate','link','symlink'):
    if hasattr(_os, _n):
        try:
            setattr(_os, _n, _deny)
        except Exception:
            pass
_BLOCK = {'subprocess','multiprocessing','ctypes','socket','urllib','http','httplib',
          'requests','ftplib','smtplib','telnetlib','ssl','webbrowser','shutil','pty',
          'pickle','marshal','importlib','_winapi','_posixsubprocess','_socket','_ctypes',
          'winreg','msvcrt'}
_real_import = _bi.__import__
def _safe_import(name, globals=None, *a, **k):
    # Solo se veta lo que importa el CODIGO DEL MODELO: la biblioteca estandar usa por dentro
    # algunos de estos modulos (unittest, dataclasses...) y vetarlos ahi la dejaba inservible.
    _de = (globals or {}).get('__name__', '__main__')
    if _de in ('__main__', None) and (name.split('.')[0] in _BLOCK or name in _BLOCK):
        raise ImportError('modulo %r bloqueado en el sandbox' % name)
    return _real_import(name, globals, *a, **k)
_bi.__import__ = _safe_import
_CWD = _os.path.realpath(_os.getcwd())
# En el binario empaquetado, los `import` leen la biblioteca estandar del propio ejecutable.
_EXE = _os.path.realpath(_sys.executable) if getattr(_sys, 'frozen', False) else None
_real_open = _bi.open
def _safe_open(file, mode='r', *a, **k):
    try:
        _p = _os.path.realpath(file)
    except Exception:
        raise PermissionError('ruta invalida en el sandbox')
    if _p == _EXE and mode == 'rb':
        return _real_open(file, mode, *a, **k)
    if _p != _CWD and not _p.startswith(_CWD + _os.sep):
        raise PermissionError('acceso a fichero fuera del sandbox: %s' % file)
    return _real_open(file, mode, *a, **k)
_bi.open = _safe_open
def _instalar_auditoria():
    sys, os = _sys, _os
    real, norm, sep, fspath = os.path.realpath, os.path.normcase, os.sep, os.fspath
    cwd = norm(_CWD)
    raices = [cwd, norm(real(os.devnull))]
    for r in [sys.prefix, sys.base_prefix, sys.exec_prefix, getattr(sys, '_MEIPASS', None),
              _EXE, '/usr/share/zoneinfo', *sys.path]:
        if r:
            raices.append(norm(real(r)))
    escribe = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND
    prohibido = ('subprocess.', 'socket.', 'ctypes.', 'winreg.', 'shutil.', '_winapi.CreateP',
                 '_posixsubprocess.', 'os.system', 'os.exec', 'os.fork', 'os.kill',
                 'os.posix_spawn', 'os.spawn', 'os.startfile', 'os.remove', 'os.rename',
                 'os.rmdir', 'os.chmod', 'os.chown', 'os.lchown', 'os.link', 'os.symlink',
                 'os.truncate', 'os.chflags', 'os.utime', 'ftplib.', 'smtplib.', 'urllib.')
    def dentro(ruta, dirs):
        if isinstance(ruta, int):
            return True
        ruta = fspath(ruta)
        if isinstance(ruta, bytes):
            ruta = os.fsdecode(ruta)
        p = norm(real(ruta))
        return any(p == d or p.startswith(d.rstrip(sep) + sep) for d in dirs)
    def auditar(evento, args):
        if evento == 'open':
            ruta, modo, flags = (tuple(args) + (None, None, 0))[:3]
            muta = (set(modo) & set('wax+')) if isinstance(modo, str) else (flags or 0) & escribe
            if not dentro(ruta, raices[:2] if muta else raices):
                raise PermissionError('acceso a fichero fuera del sandbox: %s' % (ruta,))
        elif evento == 'os.mkdir':
            if not dentro(args[0], raices[:1]):
                raise PermissionError('acceso a fichero fuera del sandbox: %s' % (args[0],))
        elif evento.startswith(prohibido):
            raise PermissionError('operacion bloqueada en el sandbox: ' + evento)
    sys.dont_write_bytecode = True
    sys.addaudithook(auditar)
_instalar_auditoria()
"""

# Variables que el subproceso necesita para arrancar. Las demás (claves de API incluidas) no
# tienen por qué llegar al código que ha escrito un modelo.
_ENV_MINIMO = ("SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "PATH", "HOME", "LANG", "LC_ALL")


def _sandbox_cmd(script: str) -> list[str]:
    """Orden para ejecutar `script` en un intérprete aislado."""
    if getattr(sys, "frozen", False):
        return [sys.executable, SANDBOX_FLAG, script]
    return [sys.executable, "-I", "-X", "utf8", script]


def _sandbox_env() -> dict[str, str]:
    # `_PYI_*`: el binario onefile las usa para reutilizar lo que el padre ya descomprimió en
    # vez de volver a extraer todo el paquete en cada ejecución.
    return {
        k: v
        for k, v in os.environ.items()
        if k.upper() in _ENV_MINIMO or k.startswith(("_PYI_", "LD_LIBRARY_PATH", "DYLD_"))
    }


_FUTURE_RE = re.compile(r"^from __future__ import [\w, ]+", re.MULTILINE)


def _ejecuta(cmd: list[str], cwd: str, timeout: float) -> str:
    """Salida estándar de `cmd`, o cadena vacía si no arranca o agota el tiempo.

    `subprocess.run` no sirve: al agotarse el tiempo mata solo al proceso que lanzó. El
    binario onefile es un cargador que relanza al de verdad, así que un bucle infinito del
    modelo sobrevivía con las tuberías abiertas y la espera no acababa nunca.
    """
    try:
        proc = subprocess.Popen(
            cmd,
            cwd=cwd,
            env=_sandbox_env(),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            encoding="utf-8",
            errors="replace",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except OSError:
        return ""
    with proc:
        try:
            return proc.communicate(timeout=timeout)[0]
        except subprocess.TimeoutExpired:
            try:
                arbol = psutil.Process(proc.pid).children(recursive=True)
            except psutil.Error:
                arbol = []
            for p in (*arbol, proc):
                try:
                    p.kill()
                except (psutil.Error, OSError):
                    pass
            return ""


async def _quality_code(output: str, tests: list[str], timeout: float = 10.0) -> float:
    """Calidad 0-100 EJECUTANDO el código del modelo contra casos de prueba reales.

    Corre en un subproceso aislado (`python -I`, cwd temporal, timeout) con un SANDBOX
    (`_SANDBOX_PREAMBLE`: límites de recursos, sin red, sin syscalls destructivas, imports
    peligrosos bloqueados, `open` restringido al cwd). Activado por defecto; el gating de
    si se ejecuta o no lo decide el llamador vía `code_exec_enabled()`.
    """
    code = _extract_code(output)
    if not code.strip() or not tests:
        return 0.0
    # `from __future__` solo vale al principio del fichero, y delante va el preámbulo.
    futuros = "\n".join(_FUTURE_RE.findall(code))
    code = _FUTURE_RE.sub("", code)
    runner = (
        f"{futuros}\n"
        + _SANDBOX_PREAMBLE
        + "\n"
        + code
        + "\n\n__tests = "
        + repr(list(tests))
        + "\n"
        "__p = 0\n"
        "for __t in __tests:\n"
        "    try:\n"
        "        exec(__t, globals()); __p += 1\n"
        "    except Exception:\n"
        "        pass\n"
        "print('__RESULT__', __p, len(__tests))\n"
    )

    def _run() -> str:
        # subprocess en un HILO (vía asyncio.to_thread): no usa la maquinaria de
        # subprocesos del event loop, que falla en el SelectorEventLoop de Windows. Así el
        # scorer es robusto en cualquier loop. No bloquea el loop principal (corre en thread).
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as td:
            # En un fichero y no con `-c`: Windows corta la línea de comandos a 32 K. Y en
            # UTF-8 de punta a punta: con la codificación del sistema, un `print("→")` de
            # ejemplo reventaba el script y una solución correcta sacaba 0.
            script = Path(td) / "candidate.py"
            script.write_text(runner, encoding="utf-8", errors="replace")
            return _ejecuta(_sandbox_cmd(str(script)), td, timeout)

    try:
        out = await asyncio.to_thread(_run)
    except Exception as e:
        # Inesperado (`_ejecuta` ya atrapa sus propios fallos arriba): no tirar el
        # benchmark por esto, pero dejar rastro — un 0 silencioso aquí parecería código
        # incorrecto del modelo en vez de un fallo de infraestructura del scorer.
        logger.warning(f"Code-exec scorer failed unexpectedly: {e}")
        return 0.0
    for line in reversed(out.splitlines()):
        if line.startswith("__RESULT__"):
            parts = line.split()
            if len(parts) == 3 and parts[2].isdigit() and int(parts[2]) > 0:
                return round(int(parts[1]) / int(parts[2]) * 100, 1)
    return 0.0
