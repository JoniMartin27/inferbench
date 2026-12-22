import { createContext, useContext, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.js";
import { INITIAL_HEALTH, nextHealth, pollDelay } from "../lib/backendHealth.js";

const ConnectionContext = createContext(INITIAL_HEALTH);

export function ConnectionProvider({ children }) {
  const client = useQueryClient();
  const [state, setState] = useState(INITIAL_HEALTH);

  useEffect(() => {
    let cancelled = false;
    let timer;
    let current = INITIAL_HEALTH;
    const tick = async () => {
      const info = await api.health().catch(() => null);
      if (cancelled) return;
      const next = nextHealth(current, info);
      // Al volver el backend, lo que falló sin él se pide de nuevo.
      if (next.epoch !== current.epoch) client.invalidateQueries();
      current = next;
      setState(next);
      timer = setTimeout(tick, pollDelay(next));
    };
    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client]);

  return <ConnectionContext.Provider value={state}>{children}</ConnectionContext.Provider>;
}

// { status: "checking"|"ok"|"offline", epoch, info: respuesta de /api/health }
export const useConnection = () => useContext(ConnectionContext);
export const useDocker = () => useConnection().info?.docker ?? null;
