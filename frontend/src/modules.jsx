import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { enabledMap, isModuleEnabled, legacyModesToDisable } from "./lib/modules.js";

// Estado de los módulos, compartido por toda la app. La verdad está en el backend: aquí
// solo se cachea y se refresca (otra ventana, o un cliente MCP, pueden cambiarlo).

const LEGACY_MODES_KEY = "inferbench:modes";
const REFRESH_MS = 6000;

const ModulesContext = createContext({
  modules: null,
  ready: false,
  isEnabled: () => true,
  refresh: async () => {},
  setModule: async () => ({ changed: [] }),
});

// Lleva al backend los «modos» que la app guardaba en localStorage antes del panel. Solo
// borra la clave si todo se aplicó: si un módulo está ocupado, se reintenta otro día.
async function migrateLegacyModes() {
  let raw = null;
  try {
    raw = localStorage.getItem(LEGACY_MODES_KEY);
  } catch {
    return null;
  }
  if (raw == null) return null;
  let last = null;
  for (const id of legacyModesToDisable(raw)) {
    last = await api.setModule(id, false);
  }
  try {
    localStorage.removeItem(LEGACY_MODES_KEY);
  } catch {
    /* ignore */
  }
  return last?.modules ?? null;
}

export function ModulesProvider({ children }) {
  const [modules, setModules] = useState(null);
  // true tras el primer intento, haya contestado el backend o no: hasta entonces no se
  // sabe si la vista guardada pertenece a un módulo apagado.
  const [ready, setReady] = useState(false);
  const migrated = useRef(false);

  const refresh = useCallback(async () => {
    try {
      let list = await api.listModules();
      if (!migrated.current) {
        migrated.current = true;
        try {
          list = (await migrateLegacyModes()) ?? list;
        } catch {
          migrated.current = false; // backend ocupado o caído a mitad: se reintenta
        }
      }
      setModules(list);
    } catch {
      /* backend caído: se conserva lo último conocido */
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(id);
  }, [refresh]);

  const setModule = useCallback(async (id, enabled) => {
    const res = await api.setModule(id, enabled);
    setModules(res.modules);
    return res;
  }, []);

  const value = useMemo(() => {
    const enabled = enabledMap(modules);
    return {
      modules,
      ready,
      isEnabled: (id) => isModuleEnabled(enabled, id),
      refresh,
      setModule,
    };
  }, [modules, ready, refresh, setModule]);

  return <ModulesContext.Provider value={value}>{children}</ModulesContext.Provider>;
}

export function useModules() {
  return useContext(ModulesContext);
}
