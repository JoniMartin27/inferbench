// Pérdida por compresión: qué modelos se pueden medir, qué hay medido y qué se concluye.
// Los campos en castellano (modelo, medidas, referencia…) vienen así del backend.
import { quantBits } from "./domain.js";

/*
  measurable: modelos con dos o más versiones en disco, con su medida si la hay.
  archived: medidas de modelos que ya no las tienen; siguen siendo válidas.
  lost: versiones que saldrían de la tabla al volver a medir, porque ya no están en disco.
*/
export function lossModels(candidates, results) {
  const measured = new Map(results.map((r) => [r.modelo, r]));
  const measurable = candidates.map((c) => {
    const result = measured.get(c.modelo) ?? null;
    const lost = (result?.medidas ?? []).map((m) => m.quant).filter((q) => !c.quants.includes(q));
    return { ...c, result, lost };
  });
  const here = new Set(candidates.map((c) => c.modelo));
  return { measurable, archived: results.filter((r) => !here.has(r.modelo)) };
}

// `Llama-3.2-1B-Instruct-{quant}.gguf` → `Llama-3.2-1B-Instruct`: así llama el backend al modelo.
const baseName = (model) => model?.hf_gguf?.file_template?.replace(/[-.]\{quant\}\.gguf$/i, "") ?? null;

// ?model= puede traer el id del catálogo o el propio nombre del fichero.
export function highlightedName(param, catalog) {
  if (!param) return null;
  return baseName(catalog?.find((m) => m.id === param)) ?? param;
}
export const catalogIdOf = (modelo, catalog) => catalog?.find((m) => baseName(m) === modelo)?.id ?? null;

// Tamaño del fichero en disco, o null si ya no está.
export function versionSizeGb(modelo, quant, files) {
  const names = [`${modelo}-${quant}.gguf`, `${modelo}.${quant}.gguf`].map((n) => n.toLowerCase());
  return files?.find((f) => names.includes(f.filename.toLowerCase()))?.size_gb ?? null;
}

// La versión más ligera que apenas se distingue de la referencia, o null si todas se notan.
export function lightestSafe(medidas) {
  const safe = medidas.filter((m) => !m.es_referencia && !m.error && m.same_top_pct >= 90);
  return safe.sort((a, b) => (quantBits(a.quant) ?? 0) - (quantBits(b.quant) ?? 0))[0] ?? null;
}

export const comparedCount = (medidas) =>
  medidas.filter((m) => !m.es_referencia && !m.error && m.same_top_pct != null).length;

// Minutos que tardó la última medida de ese modelo; 0 o nada → null.
export function lastMinutes(result) {
  const seconds = (result?.medidas ?? []).reduce((sum, m) => sum + (m.segundos || 0), 0);
  return seconds ? Math.max(1, Math.round(seconds / 60)) : null;
}

// --- Opciones -------------------------------------------------------------------------------
// El backend no valida estos límites: sin ellos, un valor absurdo falla a mitad de la medida.
export const LOSS_OPTIONS = [
  { key: "chunks", min: 1, max: 10000 }, // vacío = el texto entero
  { key: "ctx", min: 128, max: 8192 },
  { key: "ngl", min: 0, max: 999 },
];
export const EMPTY_LOSS_OPTIONS = { chunks: "", ctx: "", ngl: "" };

const blank = (v) => v === "" || v == null;

export function lossOptionInvalid({ min, max }, value) {
  if (blank(value)) return false;
  const n = Number(value);
  return !Number.isInteger(n) || n < min || n > max;
}

export const lossOptionsValid = (values) => LOSS_OPTIONS.every((o) => !lossOptionInvalid(o, values[o.key]));

// Lo que se deja vacío no se envía: el backend pone su valor.
export function lossBody(modelo, values) {
  const body = { modelo };
  for (const { key } of LOSS_OPTIONS) if (!blank(values[key])) body[key] = Number(values[key]);
  return body;
}
