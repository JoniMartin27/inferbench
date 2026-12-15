// Lógica pura de los módulos activables (sin React ni DOM, para poder probarla con
// `node --test`). El estado real vive en el backend (`GET /api/modules`); esto solo decide
// qué enseña la UI con ese estado.

// Vista del sidebar -> módulo del backend del que depende. Las vistas que no están aquí
// (guía, dashboard, modelos, motores, módulos, ajustes) se apoyan solo en módulos base y
// están siempre visibles.
export const VIEW_MODULE = {
  benchmark: "benchmark",
  serve: "serve",
  quality: "quality",
  history: "history",
};

// { id: enabled } a partir de la lista del backend. `null` = aún no se sabe.
export function enabledMap(list) {
  if (!Array.isArray(list)) return null;
  return Object.fromEntries(list.map((m) => [m.id, !!m.enabled]));
}

// Sin respuesta del backend todavía (o backend caído) se enseña todo: esconder la app
// entera porque no contesta sería peor que enseñar una vista que dará error.
export function isModuleEnabled(enabled, moduleId) {
  if (!enabled) return true;
  return enabled[moduleId] !== false;
}

export function isViewVisible(viewId, enabled) {
  const moduleId = VIEW_MODULE[viewId];
  return !moduleId || isModuleEnabled(enabled, moduleId);
}

// Antes de existir el panel, la app guardaba dos «modos» en localStorage
// (`inferbench:modes`) que solo escondían pestañas. Esto traduce ese valor a los módulos
// que hay que apagar para que quien tenía un modo apagado lo siga teniendo. Devuelve ids.
//   benchmark:false escondía Benchmark, Calidad e Historial (y Dashboard/Modelos/Motores,
//   que ahora son base y no se apagan).
//   serve:false escondía Serve / MCP; MCP cae solo al apagar Serve.
export function legacyModesToDisable(raw) {
  let modes;
  try {
    modes = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return [];
  }
  if (!modes || typeof modes !== "object") return [];
  const off = [];
  // El invariante viejo era «nunca los dos apagados»: si lo estaban, mandaba benchmark.
  const benchmarkOff = modes.benchmark === false && modes.serve !== false;
  if (benchmarkOff) off.push("benchmark", "quality", "history");
  if (modes.serve === false) off.push("serve");
  return off;
}
