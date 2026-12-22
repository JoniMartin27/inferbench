// Cifras de la lista. /api/history no las trae, pero el endpoint de comparar devuelve muchas
// pruebas de una vez: con 148 son dos peticiones y menos de medio segundo.
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.js";
import { chunk } from "../../lib/resultsList.js";
import { outcomeOf, summarizeRun } from "../../lib/runSummary.js";

const PER_REQUEST = 100;
// Una prueba terminada no cambia: se pide una vez. Solo se guardan las cifras, no las respuestas.
const cache = new Map();

async function fetchSummaries(ids) {
  const missing = ids.filter((id) => !cache.has(id));
  for (const part of await Promise.all(chunk(missing, PER_REQUEST).map(api.compareRuns))) {
    for (const detail of part) {
      const s = summarizeRun(detail);
      cache.set(s.id, { speed: s.speed, score: s.score, answered: s.answered, total: s.total, outcome: outcomeOf(s) });
    }
  }
  return Object.fromEntries(ids.filter((id) => cache.has(id)).map((id) => [id, cache.get(id)]));
}

export function useSummaries(runs) {
  const ids = runs.filter((r) => r.status !== "running").map((r) => r.id);
  return useQuery({
    queryKey: ["history", "summaries", ids],
    queryFn: () => fetchSummaries(ids),
    enabled: ids.length > 0,
    staleTime: Infinity,
    placeholderData: (previous) => previous,
  });
}
