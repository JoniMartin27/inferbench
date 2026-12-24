// Qué dice una prueba guardada: cifras limpias, medias y en qué falla. Puro, sin React.
import { PROMPTS, PROMPT_GROUPS, isCloud, sortPrompts } from "./domain.js";
import { average, parseRun } from "./runs.js";

const number = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
// El backend guarda 0 cuando no pudo medir: enseñarlo parecería una medida.
const measured = (v) => (number(v) > 0 ? v : null);

// Lo que se guarda de la respuesta del modelo se corta aquí (OUTPUT_LIMIT en core/benchmark.py).
export const OUTPUT_LIMIT = 12000;

export function cleanResult(result, cloud) {
  const ok = !result.error;
  // Con una sola pasada la desviación es 0 por definición, no porque no haya margen.
  const margin = (v) => (ok && result.n_samples > 1 ? number(v) : null);
  const local = (v) => (ok && !cloud ? measured(v) : null);
  return {
    prompt: result.prompt_id,
    error: result.error || "",
    speed: ok ? measured(result.tps) : null,
    speedMargin: margin(result.tps_std),
    ttft: ok ? measured(result.ttft_ms) : null,
    ttftMargin: margin(result.ttft_std),
    prefill: ok ? measured(result.prefill_tps) : null,
    score: ok ? number(result.quality) : null,
    // Memoria en uso en todo el equipo; en la nube no dice nada del modelo.
    vram: local(result.vram_gb),
    ram: local(result.ram_gb),
    tokens: ok ? measured(result.ctx_used) : null,
    samples: result.n_samples || null,
    output: result.raw_output || "",
    version: result.prompt_version ?? null,
    scorer: result.scorer || null,
  };
}

const max = (items, key) => {
  const values = items.map((i) => i[key]).filter((v) => v != null);
  return values.length ? Math.max(...values) : null;
};

export function averages(items) {
  return {
    speed: average(items, "speed"),
    speedMargin: average(items, "speedMargin"),
    ttft: average(items, "ttft"),
    ttftMargin: average(items, "ttftMargin"),
    prefill: average(items, "prefill"),
    score: average(items, "score"),
    vram: max(items, "vram"),
    ram: max(items, "ram"),
  };
}

// detail: { run, results } tal como lo devuelve el backend.
export function summarizeRun(detail) {
  const run = parseRun(detail.run);
  const cloud = isCloud(run.engine);
  const byPrompt = new Map(detail.results.map((r) => [r.prompt_id, cleanResult(r, cloud)]));
  const items = sortPrompts([...byPrompt.keys()]).map((id) => byPrompt.get(id));
  const answered = items.filter((i) => !i.error).length;
  const planned = run.opts.prompts?.length ?? 0;
  return {
    ...run,
    items,
    answered,
    // Una prueba terminada pudo saltarse preguntas (imágenes en un modelo que no ve).
    total: run.status === "done" ? items.length : Math.max(planned, items.length),
    ...averages(items),
  };
}

// Cómo contar el final: el estado «done» del backend incluye pruebas en las que falló todo.
export function outcomeOf(summary) {
  if (summary.status !== "done") return summary.status;
  if (summary.answered === 0) return "nothing";
  return summary.answered < summary.total ? "partial" : "done";
}

// La velocidad varió tanto entre repeticiones que la media dice poco.
export const isUnstable = ({ speed, speedMargin }) => speed > 0 && speedMargin > speed * 0.25;

// Velocidad comparada con leer. El umbral es el mismo que da el glosario (unos 10 tok/s).
export function speedLevel(tps) {
  if (tps == null) return null;
  if (tps >= 30) return "instant";
  if (tps >= 10) return "faster";
  if (tps >= 5) return "reading";
  return "slower";
}

export function scoreLevel(score) {
  if (score == null) return null;
  if (score >= 80) return "high";
  if (score >= 50) return "medium";
  return "low";
}

// Preguntas en las que falla, de peor a mejor. Solo las peores: con el examen entero, la lista
// completa no cabría en una frase, y está en la tabla.
export const weakSpots = (items, limit = 5) =>
  items
    .filter((i) => i.score != null && i.score < 50)
    .sort((a, b) => a.score - b.score)
    .slice(0, limit);

const GROUP_OF = new Map(PROMPTS.map((p) => [p.id, p.group]));

// Acierto medio por tema. Una media general de 60 puede ser un modelo regular en todo o uno muy
// bueno programando que se inventa datos, y no se usan para lo mismo.
export function scoresByGroup(items) {
  return PROMPT_GROUPS.map((group) => {
    const own = items.filter((i) => i.score != null && GROUP_OF.get(i.prompt) === group);
    return { group, n: own.length, score: average(own, "score") };
  }).filter((g) => g.n > 0);
}

const FAILURES = [
  [/cancell?ed|cancelado/i, "cancelled"],
  [/connection attempts failed|connect|disconnected/i, "connection"],
  [/tokens thinking/i, "thinking"],
  [/declined to answer/i, "refused"],
  [/produced no tokens/i, "empty"],
  [/exceeds? the available context|context size/i, "context"],
  [/HTTP 401|HTTP 403|API key/i, "auth"],
  [/HTTP 429/i, "rate"],
  [/model .*not found|HTTP 404/i, "model"],
  [/time(d)? ?out/i, "timeout"],
];

// Por qué no se respondió una pregunta: clave de results.failure.*, o null si no es conocido.
export const failureOf = (error) => FAILURES.find(([re]) => re.test(error || ""))?.[1] ?? null;

// La clave del juez se guardaba en claro dentro de opts_json: no puede salir en un fichero
// que se comparte.
export function withoutSecrets(detail) {
  const clean = (value) => {
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).filter(([k]) => !/^(api_?key|token|secret)$/i.test(k)).map(([k, v]) => [k, clean(v)]),
    );
  };
  let opts;
  try {
    opts = JSON.stringify(clean(JSON.parse(detail.run.opts_json)));
  } catch {
    return detail;
  }
  return { ...detail, run: { ...detail.run, opts_json: opts } };
}
