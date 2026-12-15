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
from core.benchmark import BenchmarkRequest, BenchmarkRunner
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
# inventados"). Serializamos por engine_id con un lock; runs de motores DISTINTOS sí van
# en paralelo. Los sweeps ya eran secuenciales, así que el lock no los bloquea entre sí.
_ENGINE_LOCKS: dict[str, asyncio.Lock] = {}


def _engine_lock(engine: str) -> asyncio.Lock:
    lock = _ENGINE_LOCKS.get(engine)
    if lock is None:
        lock = asyncio.Lock()
        _ENGINE_LOCKS[engine] = lock
    return lock


def _prune_runners() -> None:
    while len(_RUNNERS) > _MAX_RUNNERS:
        _RUNNERS.pop(next(iter(_RUNNERS)), None)


@router.post("/run")
async def start_run(req: BenchmarkRequest) -> dict[str, str]:
    runner = BenchmarkRunner(req)
    _RUNNERS[runner.run_id] = runner
    _prune_runners()

    # Persistir registro de la run
    with get_session() as s:
        s.add(
            BenchmarkRun(
                id=runner.run_id,
                ts=int(time.time()),
                engine=req.engine,
                hw_json=detect_hardware().model_dump_json(),
                opts_json=req.model_dump_json(exclude={"api_key"}),
                notes=req.notes,
                status="running",
            )
        )
        s.commit()

    asyncio.create_task(_run_and_persist(runner))
    return {"run_id": runner.run_id}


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
    finally:
        _ACTIVE.discard(runner.run_id)


async def _run_and_persist_inner(runner: BenchmarkRunner) -> None:
    lock = _engine_lock(runner.req.engine)
    if lock.locked():
        runner.queue.put_nowait(
            {
                "type": "log",
                "level": "info",
                "text": f"Engine {runner.req.engine} is busy with another run; waiting for its turn…",
            }
        )
    async with lock:
        started = time.time()
        await runner.run()
        ended = time.time()
    with get_session() as s:
        run = s.get(BenchmarkRun, runner.run_id)
        if run:
            run.status = "done"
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
                _RUNNERS[runner.run_id] = runner
                _prune_runners()
                state.current = runner.run_id
                state.runs.append(SweepRunRef(run_id=runner.run_id, quant=quant))
                with get_session() as s:
                    s.add(
                        BenchmarkRun(
                            id=runner.run_id,
                            ts=int(time.time()),
                            engine=sub_req.engine,
                            hw_json=detect_hardware().model_dump_json(),
                            opts_json=sub_req.model_dump_json(exclude={"api_key"}),
                            notes=f"[sweep {sweep_id}] {sub_req.notes}".strip(),
                            status="running",
                        )
                    )
                    s.commit()
                await _run_and_persist(runner)
        finally:
            state.current = None
            state.completed = True

    asyncio.create_task(runner_loop())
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


@router.get("/{run_id}/stream")
async def stream_run(run_id: str) -> EventSourceResponse:
    runner = _RUNNERS.get(run_id)
    if not runner:
        raise HTTPException(404, f"Unknown run_id: {run_id}")

    async def event_gen() -> AsyncIterator[dict[str, Any]]:
        try:
            while True:
                try:
                    evt = await asyncio.wait_for(runner.queue.get(), timeout=600.0)
                except asyncio.TimeoutError:
                    yield {"event": "error", "data": json.dumps({"error": "stream timeout"})}
                    return
                if evt.get("type") == "_eof":
                    yield {"event": "done", "data": json.dumps({"run_id": run_id})}
                    return
                yield {"event": evt.get("type", "message"), "data": json.dumps(evt)}
        finally:
            _RUNNERS.pop(run_id, None)

    return EventSourceResponse(event_gen())
