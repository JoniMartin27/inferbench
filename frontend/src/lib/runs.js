// Lógica pura sobre pruebas guardadas: medias, resumen y series para comparar.
import { sweepIdOf } from "./benchmarkConfig.js";
import { kvLabel } from "./exportResults.js";

export function safeParse(s) {
  try {
    return JSON.parse(s) || {};
  } catch {
    return {};
  }
}

// Fila de /api/history con sus JSON ya abiertos.
export function parseRun(run) {
  const opts = safeParse(run.opts_json);
  return {
    id: run.id,
    ts: run.ts,
    engine: run.engine,
    status: run.status,
    error: run.error || "",
    notes: String(run.notes || opts.notes || "").replace(/^\[sweep [^\]]*\]\s*/, ""),
    sweepId: sweepIdOf(run.notes || opts.notes),
    model: opts.model || run.engine,
    quant: opts.quant || "",
    opts,
    hardware: safeParse(run.hw_json),
  };
}

export function goodResults(results) {
  return (results || []).filter((r) => !r.error);
}

// Estas medidas valen 0 cuando no se pudieron tomar.
const ZERO_IS_MISSING = new Set(["tps", "ttft_ms", "prefill_tps"]);

function values(results, key) {
  return goodResults(results)
    .map((r) => r[key])
    .filter((v) => typeof v === "number" && (v > 0 || !ZERO_IS_MISSING.has(key)));
}

// null si no hay ningún resultado bueno: un 0 parecería una medida.
export function average(results, key) {
  const v = values(results, key);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

export function peak(results, key) {
  const v = values(results, key);
  return v.length ? Math.max(...v) : null;
}

// Una serie por prueba. La clave es el id: dos pruebas del mismo modelo y versión compartían
// etiqueta y una tapaba a la otra en la gráfica.
export function compareSeries(data) {
  return data.map(({ run }) => {
    const o = safeParse(run.opts_json);
    const name = [o.model || run.engine, o.quant, kvLabel(o) && `KV ${kvLabel(o)}`]
      .filter(Boolean)
      .join(" · ");
    return { key: run.id, name: `${name} · ${String(run.id).slice(0, 6)}` };
  });
}

export function compareRows(data, prompts, metric) {
  return prompts.map((prompt) => {
    const row = { prompt };
    for (const { run, results } of data) {
      const r = results.find((x) => x.prompt_id === prompt);
      row[run.id] = r && !r.error ? r[metric] ?? null : null;
    }
    return row;
  });
}

// Preguntas en las que las pruebas se midieron con enunciados distintos: sus notas no son
// comparables entre sí.
export function promptsWithMixedVersions(data) {
  const seen = new Map();
  for (const { results } of data) {
    for (const r of results) {
      if (!seen.has(r.prompt_id)) seen.set(r.prompt_id, new Set());
      seen.get(r.prompt_id).add(r.prompt_version ?? null);
    }
  }
  return [...seen].filter(([, versions]) => versions.size > 1).map(([id]) => id);
}
