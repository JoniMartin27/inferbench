// Las cuentas de Inicio: hasta dónde llega el equipo, qué recomendarle y qué le falta por hacer.
import { VERDICTS, isImageModel, verdictRank } from "./domain.js";

// Mayor modelo de texto que va fluido (en miles de millones de parámetros), o null.
// `rows` es /api/models/compat/all calculado con DEFAULT_COMPAT.
export function largestFluid(rows) {
  const sizes = (rows ?? [])
    .filter((r) => !isImageModel(r.model) && VERDICTS[r.status]?.tone === "ok")
    .map((r) => r.model.params_b);
  return sizes.length ? Math.max(...sizes) : null;
}

/*
  Recomendados en el orden del backend, con el veredicto de `rows`: así el mismo modelo no sale
  «va fluido» aquí y «va lento» en el selector. Primero los que van fluidos; si no llegan, los
  mejores de los demás.
*/
export function pickRecommended(recommendations, rows, count = 4) {
  const status = new Map((rows ?? []).map((r) => [r.model.id, r.status]));
  const all = (recommendations ?? [])
    .filter((r) => !isImageModel(r.model))
    .map((r) => ({ model: r.model, status: status.get(r.model.id) }))
    .filter((r) => VERDICTS[r.status]?.runs);
  const fluid = all.filter((r) => VERDICTS[r.status].tone === "ok");
  const rest = all
    .filter((r) => VERDICTS[r.status].tone !== "ok")
    .sort((a, b) => verdictRank(a.status) - verdictRank(b.status));
  return [...fluid, ...rest].slice(0, count);
}

/*
  Primeros pasos, marcados con datos reales. Los de una función apagada no salen, y con todos
  hechos no queda ninguno.
    runs: historial (o [] si está apagado). localCount: ficheros de modelo en el equipo.
    served: hay un modelo cargado ahora. usedBefore: se vio cargado alguna vez.
*/
export function firstSteps({ runs = [], localCount = 0, served, usedBefore, enabled }) {
  const done = runs.filter((r) => r.status === "done").length;
  const steps = [
    { id: "model", to: "/models", done: localCount > 0 || runs.length > 0 || !!served },
    enabled.benchmark && enabled.history && { id: "measure", to: "/measure", done: done > 0 },
    enabled.serve && { id: "use", to: "/use", done: !!(served || usedBefore) },
    enabled.benchmark && enabled.history && { id: "compare", to: "/results", done: done > 1 },
  ].filter(Boolean);
  return steps.every((s) => s.done) ? [] : steps;
}
