// Lógica pura de las funciones que se encienden y apagan. El estado real vive en el backend
// (`GET /api/modules`); esto solo decide qué enseña la interfaz con ese estado.

// Primer tramo de la ruta → módulo del que depende. Lo que no está aquí se apoya solo en
// módulos base y se ve siempre.
export const ROUTE_MODULE = {
  measure: "benchmark",
  results: "history",
  use: "serve",
};
// Excepciones por ruta completa.
const SUBROUTE_MODULE = { "/measure/compression": "quality", "/use/connect": "serve" };

export function moduleForPath(pathname) {
  const path = pathname.replace(/\/+$/, "") || "/";
  return SUBROUTE_MODULE[path] ?? ROUTE_MODULE[path.split("/")[1]] ?? null;
}

// { id: enabled } a partir de la lista del backend. `null` = aún no se sabe.
export function enabledMap(list) {
  if (!Array.isArray(list)) return null;
  return Object.fromEntries(list.map((m) => [m.id, !!m.enabled]));
}

// Sin respuesta del backend todavía (o caído) se enseña todo: esconder la app entera porque
// no contesta sería peor que enseñar una página que dará error.
export function isModuleEnabled(enabled, moduleId) {
  if (!enabled) return true;
  return enabled[moduleId] !== false;
}

// Antes de existir los módulos, la app guardaba dos «modos» en localStorage
// (`inferbench:modes`) que solo escondían pestañas. Esto traduce ese valor a los módulos que
// hay que apagar para que quien tenía un modo apagado lo siga teniendo.
//   benchmark:false escondía Benchmark, Calidad e Historial.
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
