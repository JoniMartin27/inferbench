import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.js";
import { httpStatus } from "../lib/errors.js";
import { enabledMap, isModuleEnabled, legacyModesToDisable } from "../lib/modules.js";

// Funciones que se pueden encender y apagar. La verdad está en el backend; otra ventana o un
// cliente MCP pueden cambiarla, así que se refresca.
const KEY = ["modules"];
const LEGACY_MODES_KEY = "inferbench:modes";

const ModulesContext = createContext(null);

async function fetchModules() {
  try {
    return await api.modules();
  } catch (e) {
    // 404 es una respuesta: un backend anterior a los módulos, con todo encendido.
    if (httpStatus(e) === 404) return [];
    throw e;
  }
}

// La app guardaba dos «modos» en localStorage antes de existir los módulos. Solo se borra la
// clave si todo se aplicó; si algo estaba ocupado, se reintenta en el próximo arranque.
async function migrateLegacyModes() {
  const raw = localStorage.getItem(LEGACY_MODES_KEY);
  if (raw == null) return;
  for (const id of legacyModesToDisable(raw)) await api.setModule(id, false);
  localStorage.removeItem(LEGACY_MODES_KEY);
}

export function ModulesProvider({ children }) {
  const client = useQueryClient();
  const { data: modules, isSuccess } = useQuery({
    queryKey: KEY,
    queryFn: fetchModules,
    refetchInterval: 6000,
  });

  const migrated = useRef(false);
  useEffect(() => {
    if (!isSuccess || migrated.current) return;
    migrated.current = true;
    migrateLegacyModes()
      .catch(() => {})
      .finally(() => client.invalidateQueries({ queryKey: KEY }));
  }, [isSuccess, client]);

  const setModule = useCallback(
    async (id, enabled) => {
      // Un listado pedido antes del cambio llegaría rancio y el interruptor rebotaría.
      await client.cancelQueries({ queryKey: KEY });
      const res = await api.setModule(id, enabled);
      await client.cancelQueries({ queryKey: KEY });
      client.setQueryData(KEY, res.modules);
      return res; // { changed: [ids, incluidos los arrastrados], modules }
    },
    [client],
  );

  const value = useMemo(() => {
    const enabled = enabledMap(modules);
    return {
      modules: modules ?? null,
      // Hasta que el backend conteste no se sabe si una página está apagada.
      ready: isSuccess,
      isEnabled: (id) => isModuleEnabled(enabled, id),
      setModule,
    };
  }, [modules, isSuccess, setModule]);

  return <ModulesContext.Provider value={value}>{children}</ModulesContext.Provider>;
}

// { modules, ready, isEnabled(id), setModule(id, bool) }
export const useModules = () => useContext(ModulesContext);
