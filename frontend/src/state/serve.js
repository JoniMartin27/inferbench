// Modelo cargado para usarlo (uno a la vez).
import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.js";
import { useModules } from "./modules.jsx";

const KEY = ["serve"];
const LOADING = ["downloading", "starting"];

export const isServeLoading = (status) => LOADING.includes(status?.phase);

// El backend no recuerda que se haya usado un modelo: se apunta al verlo cargado.
export const USED_KEY = "inferbench:used";
async function fetchStatus() {
  const status = await api.serveStatus();
  try {
    if (status.served) localStorage.setItem(USED_KEY, "1");
  } catch {
    /* sin localStorage, el paso «Úsalo» de Inicio sigue pendiente */
  }
  return status;
}

// status: { served, model_id, engine, quant, context, modality, endpoint, phase, progress,
//           message, image_defaults } — phase: idle | downloading | starting | ready | error
export function useServe() {
  const client = useQueryClient();
  const { isEnabled } = useModules();
  const { data: status, isPending, error } = useQuery({
    queryKey: KEY,
    queryFn: fetchStatus,
    enabled: isEnabled("serve"),
    // Listo también se sigue mirando: el motor puede caerse o pararlo otra app por MCP.
    refetchInterval: (query) => (isServeLoading(query.state.data) ? 1500 : 6000),
  });

  // body: { model_id, engine: "llamacpp"|"stablediffusion", quant?: null, context?: null }
  const load = useCallback(
    async (body) => {
      await client.cancelQueries({ queryKey: KEY });
      const next = await api.serveLoad(body);
      client.setQueryData(KEY, next);
      return next;
    },
    [client],
  );

  // Sirve también para cancelar una carga a medias.
  const unload = useCallback(async () => {
    await api.serveUnload();
    await client.invalidateQueries({ queryKey: KEY });
  }, [client]);

  return {
    status: status ?? null,
    isPending,
    error,
    loading: isServeLoading(status),
    ready: status?.phase === "ready",
    load,
    unload,
  };
}
