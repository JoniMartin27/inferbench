import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, httpStatus } from "./api";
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
// borra la clave si todo se aplicó: si un módulo está ocupado, se reintenta en el próximo
// arranque de la app (no en cada refresco: pisaría lo que el usuario cambie entretanto).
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
  // true cuando el backend ha contestado: hasta entonces no se sabe si la vista guardada
  // pertenece a un módulo apagado. Que no conteste no cuenta como respuesta.
  const [ready, setReady] = useState(false);
  const migrated = useRef(false);
  // Generación del estado: sube con cada cambio. Un listado pedido antes de un cambio
  // llega rancio y se descarta, o el interruptor rebotaría hasta el siguiente refresco.
  const gen = useRef(0);

  const refresh = useCallback(async () => {
    const mine = gen.current;
    try {
      let list = await api.listModules();
      if (!migrated.current) {
        migrated.current = true;
        try {
          list = (await migrateLegacyModes()) ?? list;
        } catch {
          list = await api.listModules(); // pudo aplicarse a medias: se relee
        }
      }
      if (mine === gen.current) setModules(list);
      setReady(true);
    } catch (e) {
      // Backend caído: se conserva lo último conocido y se reintenta. Un 404 sí es una
      // respuesta: un backend anterior al panel de módulos, con todo encendido.
      if (httpStatus(e) === 404) setReady(true);
    }
  }, []);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(id);
  }, [refresh]);

  const setModule = useCallback(async (id, enabled) => {
    gen.current += 1;
    try {
      const res = await api.setModule(id, enabled);
      setModules(res.modules);
      return res;
    } finally {
      gen.current += 1;
    }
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
