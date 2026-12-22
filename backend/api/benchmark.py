"""Endpoints /api/benchmark — POST /run, GET /stream/{run_id} (SSE), POST /stop/{run_id}."""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from typing import Any, AsyncIterator

from fastapi import APIRouter, HTTPException
from loguru import logger
from sse_starlette.sse import EventSourceResponse

from pydantic import BaseModel, Field

from core import lookspan
from core.benchmark import SECRETOS, API_ENGINES, BenchmarkRequest, BenchmarkRunner
from core.hardware import detect_hardware
from db import BenchmarkResult, BenchmarkRun, get_session
from modules import state as module_state

router = APIRouter(prefix="/api/benchmark", tags=["benchmark"])

# Estado en memoria de runs activas. Cap explícito: si un cliente postea runs sin
# conectarse al stream SSE, los runners quedan huérfanos. Purgamos los más viejos
# cuando se supera el límite para evitar fuga de memoria.
_RUNNERS: dict[str, BenchmarkRunner] = {}
_MAX_RUNNERS = 100

# Un solo motor/puerto físico por engine_id (un llama-server en :8080, un contenedor
# inferbench-<engine>, etc.). Si dos runs del MISMO motor corren a la vez se pisan el
# arranque y las métricas se atribuyen al modelo equivocado (rompe la regla "no datos
# inventados"). Serializamos con un lock; las APIs sí van en paralelo con lo demás. Los sweeps ya eran secuenciales, así que el lock no los bloquea entre sí.
_ENGINE_LOCKS: dict[str, asyncio.Lock] = {}


def _engine_lock(engine: str) -> asyncio.Lock:
    # Todos los motores locales comparten turno: aunque usen puertos distintos, usan la misma
    # GPU, y dos mediciones a la vez se reparten la tarjeta y salen las dos falseadas.
    engine = engine if engine in API_ENGINES else "local"
    lock = _ENGINE_LOCKS.get(engine)
    if lock is None:
        lock = asyncio.Lock()
        _ENGINE_LOCKS[engine] = lock
    return lock


def _prune_runners() -> None:
    # Nunca una en marcha: sin su runner no se puede parar ni volver a mirar.
    acabados = [k for k in _RUNNERS if k not in _ACTIVE]
    for k in acabados[: max(0, len(_RUNNERS) - _MAX_RUNNERS)]:
        _RUNNERS.pop(k, None)


# asyncio solo guarda referencias débiles a las tareas: sin esto, el recolector puede
# llevarse una medición a medias.
_TASKS: set[asyncio.Task] = set()


def _launch(coro) -> None:
    def _fin(t: asyncio.Task) -> None:
        _TASKS.discard(t)
        if not t.cancelled() and t.exception():
            logger.error(f"benchmark task failed: {t.exception()}")

    task = asyncio.create_task(coro)
    _TASKS.add(task)
    task.add_done_callback(_fin)


@router.post("/run")
async def start_run(req: BenchmarkRequest) -> dict[str, str]:
    runner = BenchmarkRunner(req)
    # Persistir registro de la run
    with get_session() as s:
        s.add(
            BenchmarkRun(
                id=runner.run_id,
                ts=int(time.time()),
                engine=req.engine,
                hw_json=detect_hardware().model_dump_json(),
                opts_json=req.model_dump_json(exclude=SECRETOS),
                notes=req.notes,
                status="running",
            )
        )
        s.commit()

    _RUNNERS[runner.run_id] = runner
    _ACTIVE.add(runner.run_id)
    _prune_runners()
    _launch(_run_and_persist(runner))
    return {"run_id": runner.run_id}


class ActiveRun(BaseModel):
    run_id: str
    engine: str
    model: str
    quant: str
    prompts: list[str]


class SweepRunRef(BaseModel):
    run_id: str
    quant: str


class SweepState(BaseModel):
    id: str
    queue: list[str]
    runs: list[SweepRunRef] = Field(default_factory=list)
    current: str | None = None
    cancelled: bool = False
    completed: bool = False


class ActiveRuns(BaseModel):
    runs: list[ActiveRun]
    sweep: SweepState | None = None


@router.get("/active")
async def active_runs() -> ActiveRuns:
    """Ejecuciones en marcha o en cola, para volver a engancharse a ellas tras recargar."""
    return ActiveRuns(
        runs=[
            ActiveRun(
                run_id=k,
                engine=r.req.engine,
                model=r.req.model,
                quant=r.req.quant,
                prompts=r.req.prompts,
            )
            for k, r in _RUNNERS.items()
            if k in _ACTIVE
        ],
        sweep=next((s for s in _SWEEPS.values() if not s.completed), None),
    )


def _merge_resolved_opts(opts_json: str | None, resolved: dict[str, Any]) -> str | None:
    """Funde en `engine_opts` la configuración que de verdad se ejecutó.

    Con `auto=true` el usuario no manda contexto ni KV-cache: los elige el planificador al
    arrancar el motor. Sin esto, el Historial enseñaba `—` en las columnas KV y CTX de la
    comparación en todas las runs automáticas — o sea, no se podía saber a posteriori con
    qué configuración se había medido. Lo resuelto MANDA sobre lo pedido: es lo que corrió.

    Nunca rompe la persistencia del run: si el JSON no se puede leer, se deja como estaba.
    """
    if not resolved or not opts_json:
        return opts_json
    try:
        opts = json.loads(opts_json)
        if not isinstance(opts, dict):
            return opts_json
        opts["engine_opts"] = {**(opts.get("engine_opts") or {}), **resolved}
        return json.dumps(opts)
    except (json.JSONDecodeError, TypeError, ValueError) as e:
        logger.warning(f"no pude guardar la config resuelta del run: {e}")
        return opts_json


# Runs que están ejecutándose AHORA. `_RUNNERS` no sirve para saberlo: un runner se queda
# ahí hasta que alguien consume su stream, haya terminado o no.
_ACTIVE: set[str] = set()


def cancel_all() -> None:
    """Para todo lo que haya en marcha o en cola (al cerrar la app)."""
    for sweep in _SWEEPS.values():
        sweep.cancelled = True
    for k in list(_ACTIVE):
        if runner := _RUNNERS.get(k):
            runner.cancel()


def active_work() -> str | None:
    """Motivo por el que el módulo de benchmark no se puede apagar ahora, o None.

    Un barrido cuenta aunque esté entre dos runs: su bucle lanza la siguiente por dentro,
    sin pasar por HTTP, así que la guarda de rutas no lo pararía.
    """
    if _ACTIVE:
        return "A benchmark is running. Stop it or wait for it to finish."
    if any(not s.completed for s in _SWEEPS.values()):
        return "A quantization sweep is running. Stop it or wait for it to finish."
    return None


async def _run_and_persist(runner: BenchmarkRunner) -> None:
    _ACTIVE.add(runner.run_id)
    try:
        await _run_and_persist_inner(runner)
    except BaseException as e:
        # Una fila en `running` sin nadie detrás se queda "en curso" para siempre.
        with get_session() as s:
            run = s.get(BenchmarkRun, runner.run_id)
            if run and run.status == "running":
                run.status = "error"
                run.error = str(e) or type(e).__name__
                s.add(run)
                s.commit()
        await runner.emit({"type": "_eof"})
        raise
    finally:
        _ACTIVE.discard(runner.run_id)


async def _wait_turn(lock: asyncio.Lock, runner: BenchmarkRunner) -> bool:
    """Espera turno para el motor. False si el usuario para la run mientras espera."""
    turno = asyncio.create_task(lock.acquire())
    parar = asyncio.create_task(runner.cancelled.wait())
    try:
        await asyncio.wait({turno, parar}, return_when=asyncio.FIRST_COMPLETED)
    finally:
        parar.cancel()
        if not turno.done():
            turno.cancel()
    await asyncio.gather(turno, return_exceptions=True)
    return not turno.cancelled()


async def _run_and_persist_inner(runner: BenchmarkRunner) -> None:
    lock = _engine_lock(runner.req.engine)
    if lock.locked():
        runner.queue.put_nowait(
            {
                "type": "log",
                "level": "info",
                "text": "Another benchmark is running; waiting for its turn…",
            }
        )
    turno = await _wait_turn(lock, runner)
    try:
        started = time.time()
        await runner.run()  # si se paró esperando turno, termina sin tocar el motor
        ended = time.time()
    finally:
        if turno:
            lock.release()
    with get_session() as s:
        run = s.get(BenchmarkRun, runner.run_id)
        if run:
            run.status = runner.outcome if runner.outcome != "running" else "done"
            run.error = runner.error
            run.opts_json = _merge_resolved_opts(run.opts_json, runner.resolved_opts)
            s.add(run)
        for r in runner.results:
            s.add(BenchmarkResult(run_id=runner.run_id, **r.model_dump()))
        s.commit()

    # Observabilidad opt-in: exporta el run como trace a lookspan (best-effort, no rompe nada).
    # Además de `LOOKSPAN_ENDPOINT`, el módulo tiene que estar activo en el panel.
    if not module_state.is_enabled("lookspan"):
        return
    await lookspan.export_run(
        runner.run_id,
        runner.req.engine,
        runner.req.model,
        runner.req.quant,
        runner.results,
        started,
        ended,
        runner.req.engine_opts,
    )


class SweepRequest(BaseModel):
    """Lanza el mismo modelo+motor con N cuantizaciones distintas (sequencialmente)."""

    base: BenchmarkRequest
    quants: list[str] = Field(min_length=1)


class StartSweepResponse(BaseModel):
    sweep_id: str
    runs_planned: int


_SWEEPS: dict[str, SweepState] = {}  # sweep_id → state
_MAX_SWEEPS = 50


@router.post("/sweep")
async def start_sweep(req: SweepRequest) -> StartSweepResponse:
    sweep_id = uuid.uuid4().hex[:10]
    state = SweepState(id=sweep_id, queue=list(req.quants))
    _SWEEPS[sweep_id] = state
    # Purgar sweeps completados más viejos si se supera el cap
    if len(_SWEEPS) > _MAX_SWEEPS:
        done = [k for k, v in _SWEEPS.items() if v.completed or v.cancelled]
        for k in done[: len(_SWEEPS) - _MAX_SWEEPS]:
            _SWEEPS.pop(k, None)

    async def runner_loop():
        # El finally es lo que suelta el módulo: sin él, un barrido que revienta dejaría
        # `benchmark` como ocupado (409 al apagarlo) hasta reiniciar el backend.
        try:
            for quant in req.quants:
                if state.cancelled:
                    break
                sub_req = req.base.model_copy(update={"quant": quant})
                runner = BenchmarkRunner(sub_req)
                state.current = runner.run_id
                state.runs.append(SweepRunRef(run_id=runner.run_id, quant=quant))
                with get_session() as s:
                    s.add(
                        BenchmarkRun(
                            id=runner.run_id,
                            ts=int(time.time()),
                            engine=sub_req.engine,
                            hw_json=detect_hardware().model_dump_json(),
                            opts_json=sub_req.model_dump_json(exclude=SECRETOS),
                            notes=f"[sweep {sweep_id}] {sub_req.notes}".strip(),
                            status="running",
                        )
                    )
                    s.commit()
                _RUNNERS[runner.run_id] = runner
                _ACTIVE.add(runner.run_id)
                _prune_runners()
                await _run_and_persist(runner)
        finally:
            state.current = None
            state.completed = True
            for ref in state.runs:
                _ACTIVE.discard(ref.run_id)

    _launch(runner_loop())
    return StartSweepResponse(sweep_id=sweep_id, runs_planned=len(req.quants))


@router.get("/sweep/{sweep_id}")
async def sweep_status(sweep_id: str) -> SweepState:
    s = _SWEEPS.get(sweep_id)
    if not s:
        raise HTTPException(404, f"Unknown sweep: {sweep_id}")
    return s


@router.post("/sweep/{sweep_id}/stop")
async def sweep_stop(sweep_id: str) -> SweepState:
    s = _SWEEPS.get(sweep_id)
    if not s:
        raise HTTPException(404, f"Unknown sweep: {sweep_id}")
    s.cancelled = True
    if s.current:
        runner = _RUNNERS.get(s.current)
        if runner:
            runner.cancel()
    return s


@router.post("/{run_id}/stop")
async def stop_run(run_id: str) -> dict[str, str | bool]:
    runner = _RUNNERS.get(run_id)
    if runner:
        runner.cancel()
        return {"run_id": run_id, "cancelled": True}
    if run_id in _ACTIVE:
        # Ya ha terminado de medir y está guardando los resultados: no hay nada que parar.
        return {"run_id": run_id, "cancelled": False}

    # No está en memoria. Antes esto era un 404 seco, y ahí estaba la trampa: una run que
    # quedó marcada `running` en la base de datos (backend caído, app cerrada a mitad) se
    # veía "en curso" en el Historial y NO había manera de pararla — el único botón para
    # hacerlo respondía 404. Si la fila sigue en `running`, el proceso que la ejecutaba ya
    # no existe: la cerramos aquí en vez de mentir diciendo que no existe.
    with get_session() as s:
        run = s.get(BenchmarkRun, run_id)
        if run and run.status == "running":
            run.status = "interrupted"
            s.add(run)
            s.commit()
            logger.info(f"Run {run_id} estaba colgada en 'running' sin proceso vivo; cerrada.")
            return {"run_id": run_id, "cancelled": True, "was_orphan": True}
    raise HTTPException(404, f"Unknown or already finished run_id: {run_id}")


def _resumen(runner: BenchmarkRunner) -> list[dict[str, Any]]:
    """Vacía los eventos atrasados y los sustituye por el estado actual."""
    finales = []
    while not runner.queue.empty():
        evt = runner.queue.get_nowait()
        if evt.get("type") in ("done", "_eof"):
            finales.append(evt)
    for evt in finales:
        runner.queue.put_nowait(evt)
    return [
        {"type": "start", "run_id": runner.run_id, "total": runner.total},
        *({"type": "result", "result": r.model_dump()} for r in runner.results),
    ]


@router.get("/{run_id}/stream")
async def stream_run(run_id: str, resume: bool = False) -> EventSourceResponse:
    """Eventos de la ejecución. Con `resume`, empieza con lo que ya se sabe de ella (total y
    resultados) en vez de con los eventos atrasados: es lo que pide la UI al recargar."""
    runner = _RUNNERS.get(run_id)
    if not runner:
        raise HTTPException(404, f"Unknown run_id: {run_id}")

    async def event_gen() -> AsyncIterator[dict[str, Any]]:
        acabado = False
        try:
            if resume:
                for evt in _resumen(runner):
                    yield {"event": evt["type"], "data": json.dumps(evt)}
            while True:
                try:
                    evt = await asyncio.wait_for(runner.queue.get(), timeout=600.0)
                except asyncio.TimeoutError:
                    if run_id in _ACTIVE:
                        continue  # descarga larga o esperando turno: sigue viva
                    yield {"event": "error", "data": json.dumps({"error": "stream timeout"})}
                    return
                if evt.get("type") == "_eof":
                    acabado = True
                    yield {"event": "done", "data": json.dumps({"run_id": run_id})}
                    return
                yield {"event": evt.get("type", "message"), "data": json.dumps(evt)}
        finally:
            # Cerrar el stream (recargar, cambiar de vista) no termina la ejecución: si se
            # olvidara el runner aquí, ya no habría forma de pararla.
            if acabado or run_id not in _ACTIVE:
                _RUNNERS.pop(run_id, None)

    return EventSourceResponse(event_gen())
