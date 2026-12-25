"""Runtime nativo: arranca motores como subprocess en lugar de contenedores Docker."""

from __future__ import annotations

import os
import signal
import socket
import subprocess
import sys
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import IO, Iterator, Optional

from loguru import logger
from pydantic import BaseModel


# Reutilizamos el mismo schema de ContainerStatus para uniformidad con docker_mgr
class ProcessStatus(BaseModel):
    name: str
    state: str  # running | exited | missing
    image: Optional[str] = None  # ruta del binario
    ports: dict = {}
    container_id: Optional[str] = None  # reusamos como pid (string)
    pid: Optional[int] = None


_PROCS: dict[str, subprocess.Popen] = {}
_LOG_FILES: dict[str, Path] = {}
_LOG_FDS: dict[str, "IO"] = {}  # file handles abiertos — cerrados en stop() para evitar fugas
_LOADED: dict[str, dict] = {}  # engine_id → {model, quant, ...} actualmente servido
_IN_USE: list[tuple[str, str]] = []  # (engine_id, motivo) de quien está midiendo ahora
# start() y stop() corren en hilos (bloquean varios segundos). Sin el candado, cancelar una
# carga mientras arranca paraba "nada" y dejaba vivo el proceso que se registraba después.
_LOCK = threading.RLock()


def engine_host() -> str:
    """Interfaz en la que escuchan los motores: solo esta máquina, salvo que se pida otra cosa.

    llama-server y sd-server no piden contraseña; en 0.0.0.0 los podía usar cualquiera de la
    red. `INFERBENCH_ENGINE_HOST=0.0.0.0` los vuelve a exponer.
    """
    return os.environ.get("INFERBENCH_ENGINE_HOST", "").strip() or "127.0.0.1"


@contextmanager
def in_use(engine_id: str, reason: str) -> Iterator[None]:
    """Marca que hay una medición en marcha: nadie debe arrancar otro motor mientras tanto."""
    marca = (engine_id, reason)
    _IN_USE.append(marca)
    try:
        yield
    finally:
        _IN_USE.remove(marca)


def engine_in_use() -> str | None:
    """Motivo por el que no se puede arrancar otro motor ahora mismo, o None."""
    return _IN_USE[0][1] if _IN_USE else None


class EngineBusyError(RuntimeError):
    """Hay una medición en marcha y quien pide el motor no es quien mide."""


def check_free() -> None:
    if ocupado := engine_in_use():
        raise EngineBusyError(f"{ocupado} Stop it or wait for it to finish.")


def served_elsewhere(engine_id: str) -> str | None:
    """Modelo que Serve mantiene cargado en OTRO motor, o None."""
    for otro, info in list(_LOADED.items()):
        if otro != engine_id and info.get("served") and status(otro).state == "running":
            return info.get("model")
    return None


_HELP: dict[tuple[str, int], str] = {}  # (ruta, mtime) → salida de `--help`


def _help_text(exe: Path) -> str:
    try:
        clave = (str(exe), exe.stat().st_mtime_ns)
        if clave not in _HELP:
            r = subprocess.run(
                [str(exe), "--help"],
                capture_output=True,
                timeout=20,
                cwd=str(exe.parent),
                stdin=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            _HELP[clave] = (r.stdout + r.stderr).decode("utf-8", errors="replace")
        return _HELP[clave]
    except (OSError, subprocess.SubprocessError) as e:
        logger.warning(f"no se pudo leer la ayuda de {exe}: {e}")
        return ""


def memory_flags(exe: Path | None, *, mlock: bool, no_mmap: bool) -> list[str]:
    """`--mlock`/`--no-mmap` en el dialecto que entienda ese llama-server.

    Las versiones nuevas los han sustituido por `--load-mode` y no arrancan con los viejos;
    los binarios ya instalados solo conocen los viejos. Sin `exe` se asume una nueva (es lo
    que trae la imagen de Docker). Lanza un proceso la primera vez: no llamar en el bucle.
    """
    if not (mlock or no_mmap):
        return []
    if exe is None or "--load-mode" in _help_text(exe):
        modo = "none" if not mlock else "mlock" if no_mmap else "mmap+mlock"
        return ["--load-mode", modo]
    return [*(["--mlock"] if mlock else []), *(["--no-mmap"] if no_mmap else [])]


def stop_all() -> None:
    """Para todos los motores que ha arrancado este proceso (al cerrar la app)."""
    with _LOCK:  # un start() a medias aún no está en _PROCS: hay que esperarlo
        for engine_id in list(_PROCS):
            _stop(engine_id)


def _port_busy(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", port)) == 0


def set_loaded(engine_id: str, info: dict | None) -> None:
    if info is None:
        _LOADED.pop(engine_id, None)
    else:
        _LOADED[engine_id] = info


def get_loaded(engine_id: str) -> dict | None:
    return _LOADED.get(engine_id)


def _log_dir() -> Path:
    base = (
        Path(os.environ["APPDATA"]) / "InferBench" / "logs"
        if os.name == "nt" and "APPDATA" in os.environ
        else Path.home() / ".inferbench" / "logs"
    )
    base.mkdir(parents=True, exist_ok=True)
    return base


def status(engine_id: str) -> ProcessStatus:
    proc = _PROCS.get(engine_id)
    name = f"native-{engine_id}"
    if proc is None:
        return ProcessStatus(name=name, state="missing")
    rc = proc.poll()
    if rc is None:
        return ProcessStatus(name=name, state="running", pid=proc.pid, container_id=str(proc.pid))
    # Proceso murió por su cuenta (crash/OOM-kill), no vía stop(): limpiar también
    # _LOADED para que get_loaded() no reporte un modelo "cargado" que ya no corre.
    _PROCS.pop(engine_id, None)
    _LOADED.pop(engine_id, None)
    return ProcessStatus(name=name, state="exited", pid=proc.pid)


def start(
    engine_id: str,
    *,
    exe: Path,
    args: list[str],
    env: dict[str, str] | None = None,
    port: int | None = None,
    outsider: bool = False,
) -> ProcessStatus:
    """`outsider`: quien llama no está midiendo, así que cede si hay una medición en marcha.

    Se comprueba aquí, ya con el candado, porque entre el 409 de la API y este punto puede
    haber una descarga de minutos.
    """
    with _LOCK:
        if outsider:
            check_free()
        return _start(engine_id, exe=exe, args=args, env=env, port=port)


def engine_env(exe: Path, extra: dict[str, str] | None = None) -> dict[str, str]:
    """El entorno de un motor. En Linux, con las bibliotecas que van a su lado (las de CUDA)."""
    env = {**os.environ, **(extra or {})}
    if sys.platform.startswith("linux"):
        rutas = [str(exe.parent), env.get("LD_LIBRARY_PATH", "")]
        env["LD_LIBRARY_PATH"] = os.pathsep.join(r for r in rutas if r)
    return env


def _start(
    engine_id: str,
    *,
    exe: Path,
    args: list[str],
    env: dict[str, str] | None,
    port: int | None,
) -> ProcessStatus:
    stop(engine_id)
    # Si el puerto lo tiene otro programa, sus respuestas pasarían por las de este motor y
    # se medirían como si fueran suyas.
    if port and _port_busy(port):
        raise RuntimeError(
            f"Port {port} is already in use by another program, so {engine_id} can't start. "
            f"Close that program and try again."
        )
    log_path = _log_dir() / f"{engine_id}.log"
    _LOG_FILES[engine_id] = log_path
    log_fd = open(log_path, "ab", buffering=0)
    creationflags = 0
    if sys.platform == "win32":
        creationflags = subprocess.CREATE_NEW_PROCESS_GROUP
    logger.info(f"native start [{engine_id}]: {exe} {' '.join(str(a) for a in args)}")
    try:
        proc = subprocess.Popen(
            [str(exe), *args],
            env=engine_env(exe, env),
            stdout=log_fd,
            stderr=subprocess.STDOUT,
            creationflags=creationflags,
            cwd=str(exe.parent),
        )
    except Exception:
        # Popen falló: no dejar el fd abierto ni una entrada de _LOG_FILES apuntando a
        # un intento que nunca llegó a tener proceso (_PROCS/_LOG_FDS nunca se poblaron).
        log_fd.close()
        _LOG_FILES.pop(engine_id, None)
        raise
    _LOG_FDS[engine_id] = log_fd
    _PROCS[engine_id] = proc
    st = status(engine_id)
    st.image = str(exe)
    if port:
        st.ports = {f"{port}/tcp": [{"HostPort": str(port)}]}
    return st


def stop(engine_id: str, *, outsider: bool = False) -> ProcessStatus:
    with _LOCK:
        if outsider:
            check_free()
        return _stop(engine_id)


def _stop(engine_id: str) -> ProcessStatus:
    proc = _PROCS.pop(engine_id, None)
    _LOADED.pop(engine_id, None)
    # Cerrar el descriptor del log para no acumular handles en reinicios repetidos
    fd = _LOG_FDS.pop(engine_id, None)
    if fd is not None:
        try:
            fd.close()
        except Exception:
            pass
    if proc and proc.poll() is None:
        try:
            if sys.platform == "win32":
                proc.send_signal(signal.CTRL_BREAK_EVENT)
            else:
                proc.terminate()
            proc.wait(timeout=5)
        except (subprocess.TimeoutExpired, OSError):
            try:
                proc.kill()
                proc.wait(timeout=2)
            except Exception:
                pass
    return ProcessStatus(name=f"native-{engine_id}", state="missing")


def logs(engine_id: str, tail: int = 200) -> str:
    path = _LOG_FILES.get(engine_id)
    if not path or not path.exists():
        return ""
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            chunk = min(size, 65536)
            f.seek(size - chunk)
            data = f.read().decode("utf-8", errors="replace")
        lines = data.splitlines()
        return "\n".join(lines[-tail:])
    except OSError:
        return ""
