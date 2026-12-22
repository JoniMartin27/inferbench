// Lógica pura sobre ejecuciones del historial: estados, medias y series de «Comparar».
import { kvLabel } from "./exportResults.js";

export function safeParse(s) {
  try {
    return JSON.parse(s) || {};
  } catch {
    return {};
  }
}

const STATUS_TONE = {
  running: "amber",
  done: "emerald",
  error: "rose",
  cancelled: "slate",
  interrupted: "purple",
};
export const RUN_STATUSES = Object.keys(STATUS_TONE);

export function statusTone(status) {
  return STATUS_TONE[status] || "slate";
}

export function statusLabel(status, t) {
  return t(`runStatus.${STATUS_TONE[status] ? status : "unknown"}`);
}

export function goodResults(results) {
  return (results || []).filter((r) => !r.error);
}

function values(results, key) {
  return goodResults(results)
    .map((r) => r[key])
    .filter((v) => typeof v === "number");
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

export function fmt(value, decimals = 1, suffix = "") {
  return value == null ? "—" : `${value.toFixed(decimals)}${suffix}`;
}

// Una serie por run. La clave es el id: dos runs del mismo modelo y cuantización (con otra
// KV-cache, o repetidas) compartían etiqueta y una tapaba a la otra en la gráfica.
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
