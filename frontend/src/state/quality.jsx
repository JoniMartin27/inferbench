// Medida de la pérdida por compresión. A nivel de app por dos motivos: sigue aunque se cambie
// de página, y el backend solo admite UN oyente por medida.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.js";
import { subscribeQuality } from "../api/streams.js";
import { httpStatus } from "../lib/errors.js";
import { useConnection } from "./connection.jsx";
import { useModules } from "./modules.jsx";

const QualityContext = createContext(null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function QualityProvider({ children }) {
  const { epoch } = useConnection();
  const { isEnabled, ready } = useModules();
  const client = useQueryClient();
  // { id, model, quant, chunk, done, total } o null
  const [job, setJob] = useState(null);
  const [last, setLast] = useState(null); // { model, outcome: "done"|"cancelled"|"error"|"lost", error }
  const jobRef = useRef(null);
  const unsubRef = useRef(null);
  const startingRef = useRef(false);

  const finish = useCallback(
    (id, outcome, error) => {
      if (jobRef.current?.id !== id) return; // solo se termina una vez
      const { model } = jobRef.current;
      unsubRef.current?.();
      unsubRef.current = null;
      jobRef.current = null;
      setJob(null);
      setLast({ id, model, outcome, error });
      client.invalidateQueries({ queryKey: ["quality"] });
      client.invalidateQueries({ queryKey: ["recommendations"] });
    },
    [client],
  );

  const attach = useCallback(
    (id, model) => {
      const mine = () => jobRef.current?.id === id;
      jobRef.current = { id, model };
      let left = null; // versiones que faltan por medir
      setJob({ id, model, quant: null, chunk: null, done: 0, total: null });
      const listen = () => {
        unsubRef.current = subscribeQuality(id, async (evt) => {
          if (!mine()) return;
          if (evt.type === "start") {
            left = evt.total;
            setJob((j) => j && { ...j, total: evt.total });
          }
          else if (evt.type === "measuring") setJob((j) => j && { ...j, quant: evt.quant, chunk: null });
          else if (evt.type === "progress") setJob((j) => j && { ...j, quant: evt.quant, chunk: evt.chunk });
          else if (evt.type === "measured") {
            if (left) left -= 1;
            setJob((j) => j && { ...j, done: j.done + 1 });
            client.invalidateQueries({ queryKey: ["quality", "results"] });
          } else if (evt.type === "done") finish(id, "done");
          else if (evt.type === "cancelled") finish(id, "cancelled");
          else if (evt.type === "error") finish(id, "error", evt.detail);
          else if (evt.type === "stream_closed") {
            // Se cortó sin final: ¿sigue viva?
            while (mine()) {
              await sleep(1500);
              const active = await api.activeQuality().catch((e) => (httpStatus(e) ? { job: null } : null));
              if (!mine()) return;
              if (active?.job?.id === id) {
                listen();
                return;
              }
              // Sin haber visto llegar todas las medidas no se puede decir que terminó.
              if (active) finish(id, left === 0 ? "done" : "lost");
            }
          }
        });
      };
      listen();
    },
    [client, finish],
  );

  const start = useCallback(
    async (body) => {
      if (startingRef.current || jobRef.current) return false;
      startingRef.current = true;
      setLast(null);
      try {
        const { job_id } = await api.measureQuality(body);
        attach(job_id, body.modelo);
        return true;
      } finally {
        startingRef.current = false;
      }
    },
    [attach],
  );

  const cancel = useCallback(async () => {
    if (jobRef.current) await api.cancelQuality(jobRef.current.id);
  }, []);

  const on = ready && isEnabled("quality");
  useEffect(() => {
    if (!epoch || !on) return undefined;
    let cancelled = false;
    api
      .activeQuality()
      .then(({ job: active }) => {
        if (!cancelled && active && !jobRef.current && !startingRef.current) {
          attach(active.id, active.modelo);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [epoch, on, attach]);

  useEffect(
    () => () => {
      unsubRef.current?.();
      jobRef.current = null;
    },
    [],
  );

  const value = useMemo(() => ({ job, last, start, cancel }), [job, last, start, cancel]);
  return <QualityContext.Provider value={value}>{children}</QualityContext.Provider>;
}

export const useQuality = () => useContext(QualityContext);
