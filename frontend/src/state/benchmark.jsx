// Prueba en curso (suelta o comparación de versiones), a nivel de app para que sobreviva al
// cambio de página. La ejecución vive en el backend: al recargar, o si se corta el stream, se
// pregunta a /active y se vuelve a enganchar.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.js";
import { subscribeBenchmark } from "../api/streams.js";
import { httpStatus } from "../lib/errors.js";
import {
  INITIAL_PROGRESS,
  addResult,
  afterStreamLoss,
  dropRun,
  fallbackQuant,
  reduceProgress,
  runToRecover,
  sweepRunsToLoad,
} from "../lib/liveRun.js";
import { safeParse } from "../lib/runs.js";
import { useConnection } from "./connection.jsx";
import { keys } from "./queries.js";

const MAX_EVENTS = 400;
const SWEEP_POLL_MS = 1500;
const RETRY_MAX_MS = 5000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BenchmarkContext = createContext(null);

function useBenchmarkController() {
  const { epoch } = useConnection();
  const client = useQueryClient();

  const [running, setRunning] = useState(null); // run_id o null
  const [starting, setStarting] = useState(false);
  const [sweep, setSweep] = useState(null); // estado del barrido, o null
  const [events, setEvents] = useState([]);
  const [results, setResults] = useState([]);
  const [progress, setProgress] = useState(INITIAL_PROGRESS);
  const [failures, setFailures] = useState([]); // [{ run_id, quant, error | code }]
  const [substitutions, setSubstitutions] = useState({}); // { run_id: quant medida de verdad }
  const [config, setConfig] = useState(null); // cuerpo con el que se lanzó
  const [reconnecting, setReconnecting] = useState(false);
  const [last, setLast] = useState(null); // lo último que terminó, para avisar

  // Los refs mandan sobre lo asíncrono: el estado de React va un render por detrás, y es por
  // ahí por donde un doble clic lanzaba dos pruebas.
  const runRef = useRef(null); // { run_id, quant }
  const sweepRef = useRef(null); // id del barrido que se sigue
  const startingRef = useRef(false);
  const settledRef = useRef(new Set()); // pruebas con el resultado final ya en la tabla
  const failedRef = useRef(false);
  const unsubRef = useRef(null);

  const refreshHistory = useCallback(() => {
    client.invalidateQueries({ queryKey: keys.history });
    client.invalidateQueries({ queryKey: keys.localModels });
    client.invalidateQueries({ queryKey: keys.engines });
  }, [client]);

  const settle = useCallback(
    (run, { error, code, cancelled } = {}) => {
      if (settledRef.current.has(run.run_id)) return;
      settledRef.current.add(run.run_id);
      if (error || code) {
        failedRef.current = true;
        setFailures((f) => [...f, { run_id: run.run_id, quant: run.quant, error, code }]);
      }
      refreshHistory();
      if (runRef.current?.run_id !== run.run_id) return;
      unsubRef.current?.();
      unsubRef.current = null;
      runRef.current = null;
      setRunning(null);
      setReconnecting(false);
      setProgress(INITIAL_PROGRESS);
      if (!sweepRef.current) {
        setLast({ kind: "run", run_id: run.run_id, cancelled: !!cancelled, failed: !!(error || code) });
      }
    },
    [refreshHistory],
  );

  // Trae del historial el final de una prueba cuyo stream ya no existe.
  const loadFinished = useCallback(
    async (run) => {
      let detail = null;
      try {
        detail = await api.run(run.run_id);
      } catch (e) {
        // Con Resultados apagado contesta 503: la prueba terminó, solo que no se puede leer.
        if (httpStatus(e) === 503) {
          settle(run, { code: "historyOff" });
          return;
        }
      }
      if (settledRef.current.has(run.run_id)) return;
      if (!detail) {
        settle(run, { code: "lost" });
        return;
      }
      setResults((rows) => detail.results.reduce((acc, r) => addResult(acc, run, r), rows));
      settle(run, {
        error: detail.run.error,
        code: !detail.run.error && detail.run.status === "interrupted" ? "interrupted" : undefined,
        cancelled: detail.run.status === "cancelled",
      });
    },
    [settle],
  );

  const attachRef = useRef(null);

  // Cerrar la conexión no mata la prueba: se pregunta antes de darla por perdida.
  const reconnect = useCallback(
    async (run) => {
      const mine = () => runRef.current === run;
      setReconnecting(true);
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
    [loadFinished],
  );

  const attach = useCallback(
    (run, { resume = false } = {}) => {
      unsubRef.current?.();
      runRef.current = run;
      setRunning(run.run_id);
      setProgress(INITIAL_PROGRESS);
      unsubRef.current = subscribeBenchmark(
        run.run_id,
        (evt) => {
          if (runRef.current !== run) return;
          if (evt.type === "stream_error") {
            reconnect(run);
            return;
          }
          run.attempts = 0;
          setReconnecting(false);
          // Llega uno por cada palabra: llenarían el registro y echarían lo que importa.
          if (evt.type !== "tokens") setEvents((arr) => [...arr.slice(-MAX_EVENTS), evt]);
          setProgress((p) => reduceProgress(p, evt));
          const real = fallbackQuant(evt);
          if (real && real !== run.quant) {
            setSubstitutions((s) => ({ ...s, [run.run_id]: real }));
          }
          if (evt.type === "start") setResults((rows) => dropRun(rows, run.run_id));
          else if (evt.type === "result") setResults((rows) => addResult(rows, run, evt.result));
          else if (evt.type === "done") {
            settle(run, evt);
            // Lo guardado manda: si se perdió algún aviso por el camino, aquí se completa.
            const saved = settledRef.current;
            api
              .run(run.run_id)
              .then((detail) => {
                if (settledRef.current !== saved) return; // ya ha empezado otra
                setResults((rows) => detail.results.reduce((acc, r) => addResult(acc, run, r), rows));
              })
              .catch(() => {}); // con Resultados apagado no se puede leer
          }
        },
        { resume },
      );
    },
    [reconnect, settle],
  );
  attachRef.current = attach;

  const followSweep = useCallback(
    async (initial, { resume = false } = {}) => {
      const { id } = initial;
      sweepRef.current = id;
      setSweep(initial);
      let first = true;
      let lost = false;
      let final = initial;
      while (sweepRef.current === id) {
        let state = null;
        try {
          state = await api.sweepStatus(id);
        } catch (e) {
          if (sweepRef.current !== id) return;
          if (httpStatus(e)) {
            lost = true; // contesta pero ya no lo conoce: se ha reiniciado
            break;
          }
        }
        if (sweepRef.current !== id) return;
        if (state) {
          final = state;
          setSweep(state);
          for (const run of sweepRunsToLoad(state, settledRef.current)) await loadFinished(run);
          const current = state.runs.find((r) => r.run_id === state.current);
          if (
            current &&
            runRef.current?.run_id !== current.run_id &&
            !settledRef.current.has(current.run_id)
          ) {
            attach({ ...current }, { resume: resume && first });
          }
          first = false;
          if (state.completed) break;
        }
        await sleep(SWEEP_POLL_MS);
      }
      if (sweepRef.current !== id) return;
      sweepRef.current = null;
      setSweep(null);
      if (lost) {
        failedRef.current = true;
        setFailures((f) => [...f, { run_id: null, quant: null, code: "sweepLost" }]);
        unsubRef.current?.();
        runRef.current = null;
        setRunning(null);
      }
      setLast({
        kind: "sweep",
        run_ids: final.runs.map((r) => r.run_id),
        cancelled: final.cancelled,
        failed: failedRef.current,
      });
    },
    [attach, loadFinished],
  );

  const reset = useCallback((body) => {
    setEvents([]);
    setResults([]);
    setProgress(INITIAL_PROGRESS);
    setFailures([]);
    setSubstitutions({});
    const { api_key: _, ...shown } = body; // la clave no se queda en el estado
    setConfig(shown);
    setLast(null);
    settledRef.current = new Set();
    failedRef.current = false;
  }, []);

  // Lanza si no hay nada en marcha. Devuelve false si se ha descartado; lanza si el backend
  // rechaza la petición (la página enseña el error).
  const launch = useCallback(
    async (body, sendRequest) => {
      if (startingRef.current || runRef.current || sweepRef.current) return false;
      startingRef.current = true;
      setStarting(true);
      reset(body);
      try {
        await sendRequest();
        refreshHistory();
        return true;
      } finally {
        startingRef.current = false;
        setStarting(false);
      }
    },
    [refreshHistory, reset],
  );

  const start = useCallback(
    (body) =>
      launch(body, async () => {
        const { run_id } = await api.startBenchmark(body);
        attach({ run_id, quant: body.quant });
      }),
    [attach, launch],
  );

  const startSweep = useCallback(
    (base, quants) =>
      launch({ ...base, sweepQuants: quants }, async () => {
        const { sweep_id } = await api.startSweep(base, quants);
        followSweep({ id: sweep_id, queue: quants, runs: [], current: null, cancelled: false });
      }),
    [followSweep, launch],
  );

  // Para lo que haya en marcha: en un barrido, la versión en curso y las que faltan.
  const stop = useCallback(async () => {
    const id = sweepRef.current;
    if (id) {
      const state = await api.stopSweep(id);
      // La respuesta puede llegar cuando ya ha terminado: no debe volver a ponerlo en marcha.
      if (sweepRef.current === id) setSweep(state);
    } else if (runRef.current) {
      await api.stopBenchmark(runRef.current.run_id);
    }
  }, []);

  useEffect(() => {
    if (!epoch) return undefined;
    let cancelled = false;
    const idle = () => !cancelled && !startingRef.current && !runRef.current && !sweepRef.current;

    const recover = async () => {
      const active = await api.activeBenchmarks().catch(() => null);
      if (!active || !idle()) return;
      const inSweep = active.sweep && !active.sweep.completed ? active.sweep : null;
      const run = runToRecover(active);
      if (!inSweep && !run) return;

      const source = active.runs[0] ?? inSweep?.runs.at(-1);
      const extra = inSweep ? { sweepQuants: inSweep.queue } : {};
      reset(source?.engine ? { ...source, ...extra } : null);
      if (inSweep) followSweep(inSweep, { resume: true });
      else attach({ run_id: run.run_id, quant: run.quant }, { resume: true });

      // /active trae lo básico; la configuración completa está en el historial.
      const detail = source && (await api.run(source.run_id).catch(() => null));
      const body = safeParse(detail?.run.opts_json);
      if (body.engine && (runRef.current || sweepRef.current)) setConfig({ ...body, ...extra });
    };
    recover();
    return () => {
      cancelled = true;
    };
  }, [epoch, attach, followSweep, reset]);

  useEffect(
    () => () => {
      unsubRef.current?.();
      runRef.current = null;
      sweepRef.current = null;
    },
    [],
  );

  return useMemo(
    () => ({
      running,
      starting,
      sweep,
      busy: starting || !!running || !!sweep,
      events,
      results,
      progress,
      failures,
      substitutions,
      config,
      reconnecting,
      last,
      start,
      startSweep,
      stop,
    }),
    [running, starting, sweep, events, results, progress, failures, substitutions, config, reconnecting, last, start, startSweep, stop],
  );
}

export function BenchmarkProvider({ children }) {
  const value = useBenchmarkController();
  return <BenchmarkContext.Provider value={value}>{children}</BenchmarkContext.Provider>;
}

export const useBenchmark = () => useContext(BenchmarkContext);
