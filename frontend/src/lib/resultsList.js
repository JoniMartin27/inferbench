// Lista de Resultados: filtros en la dirección, búsqueda, comparaciones agrupadas y orden.
import { quantBits } from "./domain.js";

export const SORTS = ["recent", "speed", "score", "model"];
export const EMPTY_FILTERS = { q: "", status: "", engine: "", model: "", sort: "recent" };

export function filtersFromParams(params) {
  const filters = Object.fromEntries(
    Object.entries(EMPTY_FILTERS).map(([key, empty]) => [key, params.get(key) ?? empty]),
  );
  return SORTS.includes(filters.sort) ? filters : { ...filters, sort: "recent" };
}

// Lo que está como al principio no ensucia la dirección.
export const paramsFromFilters = (filters) =>
  Object.fromEntries(Object.entries(filters).filter(([k, v]) => v && v !== EMPTY_FILTERS[k]));

export const isFiltering = ({ q, status, engine, model }) => !!(q.trim() || status || engine || model);

const plain = (s) => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// names: { model(id) } → nombre que se ve en pantalla, que es el que se busca.
export function filterRuns(runs, { q, status, engine, model }, names) {
  const words = plain(q).split(/\s+/).filter(Boolean);
  return runs.filter((run) => {
    if (status && run.status !== status) return false;
    if (engine && run.engine !== engine) return false;
    if (model && run.model !== model) return false;
    if (!words.length) return true;
    // El motor tiene su propio filtro: buscar «llama» daría todo lo medido con llama.cpp.
    const text = plain([names.model(run.model), run.model, run.quant, run.notes, run.id].join(" "));
    return words.every((w) => text.includes(w));
  });
}

// Las pruebas de una comparación de versiones, juntas y de menos a más comprimida. Con una sola
// a la vista no hay nada que comparar: va suelta.
export function groupRuns(runs) {
  const sweeps = new Map();
  for (const run of runs) {
    if (run.sweepId) sweeps.set(run.sweepId, [...(sweeps.get(run.sweepId) ?? []), run]);
  }
  const seen = new Set();
  const out = [];
  for (const run of runs) {
    const members = sweeps.get(run.sweepId);
    if (!members || members.length < 2) {
      out.push({ key: run.id, runs: [run] });
    } else if (!seen.has(run.sweepId)) {
      seen.add(run.sweepId);
      out.push({
        key: `sweep-${run.sweepId}`,
        sweep: run.sweepId,
        runs: [...members].sort((a, b) => (quantBits(b.quant) ?? 0) - (quantBits(a.quant) ?? 0)),
      });
    }
  }
  return out;
}

// summaries: { [id]: { speed, score } }. Lo que no tiene cifra va siempre al final.
export function sortGroups(groups, sort, summaries, names) {
  if (sort === "model") {
    return [...groups].sort((a, b) => names.model(a.runs[0].model).localeCompare(names.model(b.runs[0].model)));
  }
  if (sort !== "speed" && sort !== "score") {
    const newest = (g) => Math.max(...g.runs.map((r) => r.ts));
    return [...groups].sort((a, b) => newest(b) - newest(a));
  }
  const best = (group) => Math.max(...group.runs.map((r) => summaries[r.id]?.[sort] ?? -1));
  return [...groups].sort((a, b) => best(b) - best(a));
}

// Menor y mayor de una cifra en un grupo, o null si nadie la tiene.
export function rangeOf(runs, summaries, key) {
  const values = runs.map((r) => summaries[r.id]?.[key]).filter((v) => v != null);
  return values.length ? [Math.min(...values), Math.max(...values)] : null;
}

// Opciones de un filtro: solo lo que hay en la lista.
export const distinct = (runs, key) => [...new Set(runs.map((r) => r[key]).filter(Boolean))];

// Ids en trozos: van en la dirección de la petición y no pueden crecer sin límite.
export function chunk(ids, size) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}
