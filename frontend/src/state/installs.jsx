// Instalación de motores. Sigue en el backend aunque se cambie de página o se cierre el
// stream, así que el estado se combina con `installing` de /api/engines.
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { installEngine } from "../api/streams.js";
import { keys, useEngines } from "./queries.js";

const InstallsContext = createContext(null);

export function InstallsProvider({ children }) {
  const client = useQueryClient();
  const [local, setLocal] = useState({}); // { engineId: último evento }
  const promises = useRef({});

  // Se resuelve al terminar y se rechaza con el motivo. Dos llamadas comparten la misma.
  const install = useCallback(
    (engineId) => {
      if (promises.current[engineId]) return promises.current[engineId];
      const set = (evt) => setLocal((all) => ({ ...all, [engineId]: evt }));
      set({ phase: "lookup" });
      const job = installEngine(engineId, (evt) => evt.phase && set(evt)).finally(() => {
        delete promises.current[engineId];
        setLocal(({ [engineId]: _, ...rest }) => rest);
        client.invalidateQueries({ queryKey: keys.engines });
      });
      promises.current[engineId] = job;
      return job;
    },
    [client],
  );

  const value = useMemo(() => ({ local, install }), [local, install]);
  return <InstallsContext.Provider value={value}>{children}</InstallsContext.Provider>;
}

// installing: { engineId: { phase: lookup|download|extract|done|ready, pct?, downloaded?, size? } }
export function useInstalls() {
  const { local, install } = useContext(InstallsContext);
  const { data: engines } = useEngines();
  const installing = useMemo(() => {
    const remote = Object.fromEntries(
      (engines ?? []).filter((e) => e.installing).map((e) => [e.meta.id, e.installing]),
    );
    return { ...remote, ...local };
  }, [engines, local]);
  return { installing, install };
}
