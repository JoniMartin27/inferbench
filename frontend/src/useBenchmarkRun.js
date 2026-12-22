// Estado del benchmark en curso (run suelto o barrido) a nivel de App, para que sobreviva al
// cambio de vista. La ejecución vive en el backend: al recargar, o si se corta el stream, se
// pregunta a `/active` y se vuelve a enganchar.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, httpStatus, subscribeBenchmark } from "./api";
import { useT } from "./i18n/index.jsx";
import { addResult, afterStreamLoss, dropRun, runToRecover, sweepRunsToLoad } from "./lib/liveRun.js";
import { safeParse } from "./lib/runs.js";

const MAX_EVENTS = 400;
const SWEEP_POLL_MS = 1500;
const RETRY_MAX_MS = 5000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// `epoch` sube cada vez que el backend empieza a contestar (0 = todavía no lo ha hecho).
export function useBenchmarkRun(epoch) {
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;

  const [running, setRunning] = useState(null); // run_id o null
  const [starting, setStarting] = useState(false);
  const [sweep, setSweep] = useState(null); // estado del barrido en marcha, o null
  const [events, setEvents] = useState([]);
  const [results, setResults] = useState([]);
  const [progress, setProgress] = useState({});
  const [failures, setFailures] = useState([]); // [{ run_id, quant, error }]
  const [config, setConfig] = useState(null); // cuerpo con el que se lanzó lo que hay en marcha

  // Los refs mandan sobre lo asíncrono: el estado de React va un render por detrás, y es por
  // ahí por donde un doble clic lanzaba dos runs.
  const runRef = useRef(null); // { run_id, quant }
  const sweepRef = useRef(null); // id del barrido que se sigue
  const startingRef = useRef(false);
  const settledRef = useRef(new Set()); // runs con el resultado final ya en la tabla
  const unsubRef = useRef(null);

  const push = useCallback((evt) => {
    setEvents((arr) => [...arr.slice(-MAX_EVENTS), evt]);
  }, []);
  const log = useCallback((level, text) => push({ type: "log", level, text }), [push]);

  // Suelta un run que ya ha terminado, si es el que se está siguiendo.
  const settle = useCallback((run, { error } = {}) => {
    if (settledRef.current.has(run.run_id)) return;
    settledRef.current.add(run.run_id);
    if (error) setFailures((f) => [...f, { run_id: run.run_id, quant: run.quant, error }]);
    if (runRef.current?.run_id !== run.run_id) return;
    unsubRef.current?.();
    unsubRef.current = null;
    runRef.current = null;
    setRunning(null);
    setProgress({});
  }, []);

  // Trae del historial el final de un run cuyo stream ya no existe.
  const loadFinished = useCallback(
    async (run) => {
      let motivo = "benchmark.running.streamError";
      const detail = await api.getHistory(run.run_id).catch((e) => {
        if (httpStatus(e) === 503) motivo = "benchmark.running.historyOff";
        return null;
      });
      if (settledRef.current.has(run.run_id)) return;
      if (!detail) {
        settle(run, { error: tRef.current(motivo) });
        return;
      }
      setResults((rows) => detail.results.reduce((acc, r) => addResult(acc, run, r), rows));
      const interrupted =
        detail.run.status === "interrupted" && tRef.current("benchmark.running.interrupted");
      settle(run, { error: detail.run.error || interrupted });
    },
    [settle]
  );

  const attachRef = useRef(null);

  // Stream cortado: cerrar la conexión no mata el run, así que se pregunta antes de darlo
  // por perdido.
  const reconnect = useCallback(
    async (run) => {
      const mine = () => runRef.current === run;
      if (!run.attempts) log("warn", tRef.current("benchmark.running.reconnecting"));
      while (mine()) {
        await sleep(Math.min(1000 * 2 ** (run.attempts || 0), RETRY_MAX_MS));
        run.attempts = (run.attempts || 0) + 1;
        const active = await api
          .activeBenchmarks()
          .catch((e) => (httpStatus(e) ? { runs: [] } : null));
        if (!mine()) return;
        const next = afterStreamLoss(run.run_id, active);
        if (next === "resume") {
          attachRef.current(run, { resume: true });
          return;
        }
        if (next === "finished") {
          await loadFinished(run);
          return;
        }
      }
    },
    [loadFinished, log]
  );

  const attach = useCallback(
    (run, { resume = false } = {}) => {
      unsubRef.current?.();
      runRef.current = run;
      setRunning(run.run_id);
      unsubRef.current = subscribeBenchmark(
        run.run_id,
        (evt) => {
          if (runRef.current !== run) return;
          if (evt.type === "stream_error") {
            reconnect(run);
            return;
          }
          run.attempts = 0;
          push(evt);

          if (evt.type === "start") {
            setResults((rows) => dropRun(rows, run.run_id));
          } else if (evt.type === "result") {
            setResults((rows) => addResult(rows, run, evt.result));
          } else if (evt.type === "done") {
            settle(run, evt);
          } else if (evt.type === "engine.install") {
            setProgress({ ...evt, kind: "engine.install" });
          } else if (evt.type === "model.download") {
            setProgress({ ...evt, kind: "model.download" });
          } else if (evt.type === "engine.ready") {
            setProgress({ kind: "engine.ready" });
          } else if (evt.type === "tokens") {
            // Conservar el ttft ya fijado por el evento phase/ttft (que llega ANTES del primer
            // `tokens`): sin el spread, el primer `tokens` lo borraba y el panel perdía el TTFT.
            setProgress((p) => ({
              ...p,
              kind: "tokens",
              current: evt.current,
              target: evt.target,
              tps: evt.tps_current,
            }));
          } else if (evt.phase === "ttft") {
            setProgress((p) => ({ ...p, kind: "tokens", ttft: evt.ttft_ms }));
          }
        },
        { resume }
      );
    },
    [push, reconnect, settle]
  );
  attachRef.current = attach;

  const followSweep = useCallback(
    async (initial, { resume = false } = {}) => {
      const { id } = initial;
      sweepRef.current = id;
      setSweep(initial);
      let first = true;
      while (sweepRef.current === id) {
        let state = null;
        try {
          state = await api.sweepStatus(id);
        } catch (e) {
          if (sweepRef.current !== id) return;
          if (httpStatus(e)) {
            // El backend contesta pero ya no lo conoce: se ha reiniciado.
            log("error", tRef.current("benchmark.sweep.lost"));
            break;
          }
        }
        if (sweepRef.current !== id) return;
        if (state) {
          setSweep(state);
          for (const run of sweepRunsToLoad(state, settledRef.current)) await loadFinished(run);
          const current = state.runs.find((r) => r.run_id === state.current);
          if (
            current &&
            runRef.current?.run_id !== current.run_id &&
            !settledRef.current.has(current.run_id)
          ) {
            log("info", `→ ${current.quant} · run ${current.run_id}`);
            attach({ ...current }, { resume: resume && first });
          }
          first = false;
          if (state.completed) {
            log("success", tRef.current("benchmark.sweep.finished", { count: state.runs.length }));
            break;
          }
        }
        await sleep(SWEEP_POLL_MS);
      }
      if (sweepRef.current !== id) return;
      sweepRef.current = null;
      setSweep(null);
    },
    [attach, loadFinished, log]
  );

  // Ejecuta un lanzamiento si no hay nada en marcha. Devuelve false si se ha descartado.
  const launch = useCallback(async (body, send) => {
    if (startingRef.current || runRef.current || sweepRef.current) return false;
    startingRef.current = true;
    setStarting(true);
    setEvents([]);
    setResults([]);
    setProgress({});
    setFailures([]);
    setConfig(body);
    settledRef.current = new Set();
    try {
      await send();
      return true;
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }, []);

  const start = useCallback(
    (body) =>
      launch(body, async () => {
        const { run_id } = await api.startBenchmark(body);
        attach({ run_id, quant: body.quant });
      }),
    [attach, launch]
  );

  const startSweep = useCallback(
    (body) =>
      launch(body, async () => {
        const { sweepQuants: quants, ...base } = body;
        log("info", tRef.current("benchmark.sweep.starting", { quants: quants.join(", ") }));
        const { sweep_id } = await api.startSweep(base, quants);
        followSweep({ id: sweep_id, queue: quants, runs: [], current: null });
      }),
    [followSweep, launch, log]
  );

  const stop = useCallback(async () => {
    if (runRef.current) await api.stopBenchmark(runRef.current.run_id);
  }, []);

  // Para el barrido en el BACKEND: cancela la cuantización en curso y descarta las demás.
  const stopSweep = useCallback(async () => {
    if (!sweepRef.current) return;
    const id = sweepRef.current;
    const estado = await api.stopSweep(id);
    if (sweepRef.current === id) setSweep(estado); // si ya ha acabado, no se resucita
    log("warn", tRef.current("benchmark.sweep.cancelled"));
  }, [log]);

  // Reenganche al arrancar o al volver el backend.
  useEffect(() => {
    if (!epoch) return undefined;
    let cancelled = false;
    const idle = () =>
      !cancelled && !startingRef.current && !runRef.current && !sweepRef.current;

    const recover = async () => {
      const active = await api.activeBenchmarks().catch(() => null);
      if (!active || !idle()) return;
      const inSweep = active.sweep && !active.sweep.completed ? active.sweep : null;
      const run = runToRecover(active);
      if (!inSweep && !run) return;

      const source = active.runs[0] ?? inSweep?.runs.at(-1);
      const extra = inSweep ? { sweepQuants: inSweep.queue } : {};
      if (source?.engine) setConfig({ ...source, ...extra });
      log("info", tRef.current("benchmark.running.recovered"));
      if (inSweep) followSweep(inSweep, { resume: true });
      else attach({ run_id: run.run_id, quant: run.quant }, { resume: true });

      // `/active` trae lo básico; la configuración completa está en el historial.
      const detail = source && (await api.getHistory(source.run_id).catch(() => null));
      const body = safeParse(detail?.run.opts_json);
      if (body.engine && (runRef.current || sweepRef.current)) setConfig({ ...body, ...extra });
    };
    recover();
    return () => {
      cancelled = true;
    };
  }, [epoch, attach, followSweep, log]);

  // Cleanup definitivo al desmontar el hook (i.e. cerrar la app)
  useEffect(
    () => () => {
      unsubRef.current?.();
      runRef.current = null;
      sweepRef.current = null;
    },
    []
  );

  return {
    running,
    starting,
    sweep,
    busy: starting || !!running || !!sweep,
    events,
    results,
    progress,
    failures,
    config,
    start,
    startSweep,
    stop,
    stopSweep,
  };
}
