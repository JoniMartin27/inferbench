// Explorar el catálogo: qué veredicto le toca a cada modelo, filtrar, ordenar y agrupar. Puro.
import {
  DEFAULT_COMPAT,
  ENGINES,
  RECOMMENDED_QUANT,
  isImageModel,
  isUsableStatus,
  modelAvailableOn,
  modelUses,
  verdictRank,
} from "./domain.js";

export const SORTS = ["recommended", "newest", "largest", "smallest", "name"];
export const KV_CHOICES = ["f16", "q8_0", "q4_0"];
export const CONTEXT_CHOICES = [2048, 4096, 8192, 16384, 32768, 65536, 131072];

// Motores para los que tiene sentido preguntar «¿funciona en mi equipo?». En la nube el modelo
// se elige por su nombre, no de este catálogo.
export const CATALOG_ENGINES = Object.keys(ENGINES).filter(
  (id) => ENGINES[id].group !== "cloud" && !ENGINES[id].image,
);

export const DEFAULT_FILTERS = {
  query: "",
  use: "",
  family: "",
  sort: "recommended",
  all: false, // también los que no funcionan en este equipo
  low: false, // recomendar también versiones muy comprimidas
  engine: "llamacpp",
  quant: DEFAULT_COMPAT.quant,
  kvCache: DEFAULT_COMPAT.kvCache,
  contextLen: DEFAULT_COMPAT.contextLen,
  experts: true, // repartir los expertos de un MoE con la RAM
};

// Nombre en la dirección de cada filtro. Solo se escribe lo que no está en su valor normal.
const PARAMS = {
  query: "q",
  use: "use",
  family: "family",
  sort: "sort",
  all: "all",
  low: "low",
  engine: "engine",
  quant: "quant",
  kvCache: "kv",
  contextLen: "context",
  experts: "experts",
};

// Una versión que el motor no tiene daría un cálculo inventado: el backend no se queja.
export const defaultQuantFor = (quants = []) =>
  !quants.length || quants.includes(RECOMMENDED_QUANT)
    ? RECOMMENDED_QUANT
    : quants.includes("awq")
      ? "awq"
      : quants[0];

function parse(key, raw) {
  const normal = DEFAULT_FILTERS[key];
  if (raw == null) return normal;
  if (typeof normal === "boolean") return raw === "1";
  if (typeof normal === "number") {
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= 131072 ? n : normal;
  }
  if (key === "sort" && !SORTS.includes(raw)) return normal;
  if (key === "engine" && !CATALOG_ENGINES.includes(raw)) return normal;
  if (key === "kvCache" && !KV_CHOICES.includes(raw)) return normal;
  return raw;
}

export const readFilters = (params) =>
  Object.fromEntries(Object.entries(PARAMS).map(([key, name]) => [key, parse(key, params.get(name))]));

export function writeFilters(filters) {
  const out = new URLSearchParams();
  for (const [key, name] of Object.entries(PARAMS)) {
    const value = filters[key];
    if (value === DEFAULT_FILTERS[key]) continue;
    out.set(name, typeof value === "boolean" ? (value ? "1" : "0") : String(value));
  }
  return out;
}

const CALC_KEYS = ["engine", "quant", "kvCache", "contextLen", "experts"];
export const isDefaultCalc = (filters) => CALC_KEYS.every((k) => filters[k] === DEFAULT_FILTERS[k]);
export const resetCalc = (filters) => ({
  ...filters,
  ...Object.fromEntries(CALC_KEYS.map((k) => [k, DEFAULT_FILTERS[k]])),
});
export const isFiltering = (filters) =>
  !!(filters.query.trim() || filters.use || filters.family || filters.sort !== DEFAULT_FILTERS.sort);

/*
  El cálculo del backend no sabe que InferBench reparte solo los expertos de un MoE con la RAM,
  y da por lento un modelo que luego va bien. `offloaded` es el mismo listado pedido con el
  reparto puesto: se usa en los MoE que no caben enteros.
*/
export function mergeExperts(plain, offloaded) {
  if (!plain || !offloaded) return plain;
  const byId = new Map(offloaded.map((r) => [r.model.id, r]));
  return plain.map((row) =>
    row.model.is_moe && row.status !== "ok" ? byId.get(row.model.id) ?? row : row,
  );
}

/*
  Lo que de verdad pasaría al usar este modelo con este motor:
  - vLLM, SGLang y TGI no reparten con la RAM: o cabe en la gráfica o no arranca.
  - Que quepa no sirve si nadie lo ha publicado en el formato del motor.
*/
export function realStatus(status, model, engineId) {
  if (status === "nofile") return status;
  if (ENGINES[engineId]?.group === "docker" && status !== "ok") return "fail";
  if (status !== "fail" && !modelAvailableOn(model, engineId)) return "nofile";
  return status;
}

export function catalogRows(compat, engineId) {
  return (compat ?? []).map((row) => {
    const image = isImageModel(row.model);
    return {
      model: row.model,
      image,
      // Las cifras de un modelo de imagen salen de una fórmula para texto: no significan nada.
      status: image ? null : realStatus(row.status, row.model, engineId),
      quant: row.quant, // con la que se ha calculado
      totalGb: image ? null : row.estimated_total_gb,
      maxContext: image ? null : row.max_context,
    };
  });
}

const words = (text) => text.toLowerCase().split(/\s+/).filter(Boolean);

// `useLabel(use)`: el nombre que se ve, para que buscar «programación» encuentre algo.
export function matchesQuery(model, query, useLabel = (u) => u) {
  const text = [model.name, model.id, model.family, ...model.tags, ...modelUses(model).map(useLabel)]
    .join(" ")
    .toLowerCase();
  return words(query).every((w) => text.includes(w));
}

const works = (row) => row.image || isUsableStatus(row.status);
const bySize = (a, b) => b.model.params_b - a.model.params_b;
const COMPARE = {
  recommended: (a, b) => verdictRank(a.status) - verdictRank(b.status) || bySize(a, b),
  newest: (a, b) => (b.model.released ?? "").localeCompare(a.model.released ?? "") || bySize(a, b),
  largest: bySize,
  smallest: (a, b) => -bySize(a, b),
  name: (a, b) => a.model.name.localeCompare(b.model.name),
};

// → { text, image, hidden }: `hidden` son los que coinciden pero no funcionan en este equipo.
export function filterCatalog(rows, filters, useLabel) {
  const matching = rows.filter(
    ({ model }) =>
      (!filters.use || modelUses(model).includes(filters.use)) &&
      (!filters.family || model.family === filters.family) &&
      matchesQuery(model, filters.query, useLabel),
  );
  const visible = (filters.all ? matching : matching.filter(works)).sort(COMPARE[filters.sort]);
  return {
    text: visible.filter((r) => !r.image),
    image: visible.filter((r) => r.image),
    hidden: matching.length - matching.filter(works).length,
  };
}

// [{ status, rows }] en el orden en que vienen.
export function groupByVerdict(rows) {
  const groups = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last?.status === row.status) last.rows.push(row);
    else groups.push({ status: row.status, rows: [row] });
  }
  return groups;
}

// Los que se proponen para empezar: los que van fluidos, algún MoE y, si con eso no basta, los
// que van lentos. El orden es el del backend: primero los del último año y, de esos, los mayores.
// `rows` (de useCatalog) manda: un modelo que solo va fluido apretando la conversación saldría
// aquí «va fluido» y «va lento» en la lista de abajo, con la misma versión.
export function pickRecommended(recommendations, rows) {
  const listed = new Map((rows ?? []).map((r) => [r.model.id, r.status]));
  const usable = (recommendations ?? []).filter(
    ({ model, config }) =>
      !isImageModel(model) &&
      modelAvailableOn(model, config.engine) &&
      (config.quant !== DEFAULT_COMPAT.quant ||
        !listed.has(model.id) ||
        verdictRank(listed.get(model.id)) <= verdictRank(config.status)),
  );
  const take = (status, n) => usable.filter((r) => r.config.status === status).slice(0, n);
  const good = [...take("ok", 4), ...take("moe", 2)];
  return good.length >= 3 ? good : [...good, ...take("partial", 4)];
}

const FAMILY_NAMES = {
  "command-r": "Command R",
  "stable-diffusion": "Stable Diffusion",
  deepseek: "DeepSeek",
  ernie: "ERNIE",
  exaone: "EXAONE",
  flux: "FLUX",
  glm: "GLM",
  "gpt-oss": "GPT-OSS",
  internlm: "InternLM",
  lfm: "LFM",
  mimo: "MiMo",
  minicpm: "MiniCPM",
  minimax: "MiniMax",
  olmo: "OLMo",
  opencoder: "OpenCoder",
  rnj: "RNJ",
  smollm: "SmolLM",
  solar: "SOLAR",
  stablelm: "StableLM",
  starcoder: "StarCoder",
  "z-image": "Z-Image",
};
export const familyName = (family = "") =>
  FAMILY_NAMES[family] ?? family.charAt(0).toUpperCase() + family.slice(1);

export const familiesOf = (models = []) =>
  [...new Set(models.map((m) => m.family))].sort((a, b) => familyName(a).localeCompare(familyName(b)));
