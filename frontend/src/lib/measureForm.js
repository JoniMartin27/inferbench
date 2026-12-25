// Decisiones de la página «Nueva prueba»: qué versión se propone, qué deja de valer al cambiar
// de modelo o de motor, y qué impide empezar. Lo que la persona elige nunca se borra: el
// formulario guarda sus elecciones y `resolveForm` calcula lo que de verdad se envía.
import {
  COMPRESSIONS,
  EMPTY_FORM,
  buildRunBody,
  buildSweepBase,
  canSee,
  formModelId,
  formFromBody,
  isComparing,
  missing,
} from "./benchmarkConfig.js";
import {
  ENGINES,
  PROMPTS,
  RECOMMENDED_QUANT,
  canRunStatus,
  isBelowQualityFloor,
  isCloud,
  isImageModel,
  modelAvailableOn,
  quantBits,
  verdictRank,
} from "./domain.js";
import { engineOptions, optionError } from "./engineOptions.js";

// Veces que el backend repite cada pregunta (INFERBENCH_BENCH_ITERS, sin API para leerlo).
export const REPEATS = 3;

export const EMPTY_MEASURE = {
  ...EMPTY_FORM,
  quantPicked: false, // la versión la ha elegido la persona, no InferBench
  customModels: {}, // nombre escrito para cada motor de la nube y para Ollama
};

export const usesLocalFile = (form) => !!form.local && !!ENGINES[form.engine]?.localFiles;

// Con un modelo del catálogo se elige versión; un fichero, la nube y Ollama ya la traen puesta.
export const choosesVersion = (form) =>
  !isCloud(form.engine) && form.engine !== "ollama" && !usesLocalFile(form);

// --- Versiones ------------------------------------------------------------------------------
const bits = (quant) => quantBits(quant) ?? 0;
const byQuality = (a, b) => bits(b.quant) - bits(a.quant);
const runs = (row) => canRunStatus(row.status);

// La que propone el optimizador; si no está publicada o no cabe, la que mejor vaya sin bajar
// de la calidad mínima. null: ninguna funciona en este equipo.
export function recommendedQuant(quants, optimal) {
  if (!quants?.length) return optimal || RECOMMENDED_QUANT;
  const usable = quants.filter(runs);
  const same = usable.find((q) => q.quant.toLowerCase() === optimal?.toLowerCase());
  if (same) return same.quant;
  const [best] = [...usable].sort(
    (a, b) =>
      isBelowQualityFloor(a.quant) - isBelowQualityFloor(b.quant) ||
      verdictRank(a.status) - verdictRank(b.status) ||
      byQuality(a, b),
  );
  return best?.quant ?? null;
}

const usableIn = (quants) => (quant) => !quants || quants.some((q) => q.quant === quant && runs(q));

// Lo que se enseña sin desplegar: la recomendada, la elegida y la siguiente a cada lado.
export function shortVersionList(quants, recommended, chosen) {
  const usable = quants.filter(runs).sort(byQuality);
  const i = usable.findIndex((q) => q.quant === recommended);
  const show = new Set([usable[i - 1], usable[i], usable[i + 1]].filter(Boolean).map((q) => q.quant));
  for (const quant of [].concat(chosen ?? [])) show.add(quant);
  return usable.filter((q) => show.has(q.quant));
}

// Recomendada primero; el resto, de más a menos calidad.
export function sortVersions(quants, recommended) {
  return [...quants].sort(
    (a, b) => (b.quant === recommended) - (a.quant === recommended) || runs(b) - runs(a) || byQuality(a, b),
  );
}

// Con qué empieza una comparación: la propuesta y la más habitual (Q4_K_M), que es la duda de
// casi todo el mundo. Si son la misma, la siguiente con más calidad, o con menos si no la hay.
export function defaultComparison(quants, recommended) {
  const usable = (quants ?? []).filter(runs).sort(byQuality);
  const i = usable.findIndex((q) => q.quant === recommended);
  const usual = recommended !== RECOMMENDED_QUANT && usable.find((q) => q.quant === RECOMMENDED_QUANT);
  const pair = [usable[i], usual || (usable[i - 1] ?? usable[i + 1])].filter(Boolean);
  return pair.sort(byQuality).map((q) => q.quant);
}

const number = (value, fallback) =>
  value === "" || value == null || !Number.isFinite(Number(value)) ? fallback : Number(value);

/*
  El formulario tal como se envía. `ctx`: { model (del catálogo), quants, optimal, localFile }.
  Lo que ya no vale con el modelo o el motor actuales se aparta aquí, sin perderlo.
*/
export function resolveForm(form, { model, quants, optimal, localFile } = {}) {
  const out = { ...form };
  if (form.local && localFile) out.local = { ...form.local, ...localFile };
  if (choosesVersion(form)) {
    const valid = usableIn(quants);
    const recommended = recommendedQuant(quants, optimal);
    out.quant = form.quantPicked && valid(form.quant) ? form.quant : recommended;
    out.compareQuants = form.compareQuants.filter(valid).sort((a, b) => bits(b) - bits(a));
  } else {
    // Ollama usa la versión de su etiqueta: apuntar otra falsearía el resultado.
    out.quant = "";
  }
  // Sin modelo elegido aún no se sabe si ve imágenes: se respeta lo marcado.
  const sees = canSee(out, model) || !formModelId(out);
  out.prompts = form.prompts.filter((id) => sees || !PROMPTS.find((p) => p.id === id)?.vision);
  out.sampling = {
    temperature: number(form.sampling.temperature, EMPTY_FORM.sampling.temperature),
    top_p: number(form.sampling.top_p, EMPTY_FORM.sampling.top_p),
  };
  return out;
}

// { quants, body }: `quants` es null en una prueba suelta. typedKey: clave de la nube escrita para
// esta prueba; el backend no la guarda (SECRETOS en core/benchmark.py).
export function launchPlan(resolved, typedKey) {
  if (isComparing(resolved)) return { quants: resolved.compareQuants, body: buildSweepBase(resolved) };
  const body = buildRunBody(resolved);
  if (isCloud(resolved.engine) && typedKey?.trim()) body.api_key = typedKey.trim();
  return { quants: null, body };
}

// --- Cambios --------------------------------------------------------------------------------
const remember = (form) => ({ ...form.customModels, [form.engine]: form.customModel });

export function changeEngine(form, engine) {
  if (engine === form.engine) return form;
  const customModels = remember(form);
  return { ...form, engine, customModels, customModel: customModels[engine] ?? "" };
}

// choice: lo que devuelve ModelPicker, { model } o { local }.
export function pickModel(form, { model = null, local = null }) {
  return { ...form, model: local ? form.model : model, local, customModel: "" };
}

const engineCanMeasure = (id) => !!ENGINES[id] && ENGINES[id].benchmark !== false;

/*
  Parámetros de la dirección: model, quant, engine, compression, context, local, versions. Sin `engine`
  se usa llama.cpp: es con el que se calculó el veredicto de la página de la que se viene.
*/
export function applyParams(form, params) {
  let next = form;
  const { model, local, quant, engine, compression, context, versions } = params;
  if (engineCanMeasure(engine)) next = changeEngine(next, engine);
  else if (model || local) next = changeEngine(next, "llamacpp");
  if (local) {
    next = changeEngine(next, "llamacpp");
    next = pickModel(next, { local: { path: local, filename: local.split(/[\\/]/).pop() } });
  } else if (model && isCloud(next.engine)) next = { ...next, customModel: model };
  else if (model) {
    next = pickModel(next, { model });
    next = { ...next, compare: false, quantPicked: false };
  }
  if (quant) next = { ...next, quant, quantPicked: true, compare: false };
  if (COMPRESSIONS.includes(compression)) next = { ...next, compression };
  if (Number(context) > 0) next = { ...next, options: { ...next.options, contextLen: Number(context) } };
  const list = (versions ?? "").split(",").filter(Boolean);
  if (list.length > 1) next = { ...next, compare: true, compareQuants: list };
  return next;
}

// Repetir una prueba guardada. `catalog`: modelos conocidos, para saber si lo que se midió en
// Ollama era del catálogo o una etiqueta escrita a mano.
export function repeatForm(body, { exact = false, catalog } = {}) {
  const form = { ...EMPTY_MEASURE, ...formFromBody(body, { exact }), quantPicked: !!body.quant };
  form.prompts = form.prompts.filter((id) => PROMPTS.some((p) => p.id === id));
  const known = !catalog || catalog.some((m) => m.id === form.model);
  if (form.engine === "ollama" && form.model && !known) {
    form.customModel = form.model;
    form.model = null;
  }
  return form;
}

// --- Motor ----------------------------------------------------------------------------------
// state: ready | installs (se descarga solo al empezar) | missing (hay que instalarlo) |
//        dockerOff | dockerMissing | cloud | unknown
export function engineState(engine) {
  if (!engine) return { state: "unknown" };
  const { id } = engine.meta;
  if (isCloud(id)) return { state: "cloud" };
  const runtime = (name) => engine.runtimes?.find((r) => r.runtime === name);
  if (ENGINES[id]?.group === "docker") {
    const docker = runtime("docker");
    if (docker?.ready) return { state: "ready" };
    return { state: docker?.detail_key === "startDockerDesktop" ? "dockerOff" : "dockerMissing" };
  }
  // Medir usa siempre el programa nativo: que haya Docker no sirve aquí.
  if (runtime("native")?.ready) return { state: "ready" };
  if (id === "llamacpp") return { state: "installs" };
  return { state: "missing", url: runtime("native")?.install_url ?? null };
}
const ENGINE_WORKS = ["ready", "installs", "cloud", "unknown"];
export const engineUsable = (engine) => ENGINE_WORKS.includes(engineState(engine).state);

// ¿Pide el modelo un llama.cpp más nuevo que el instalado? Al empezar se actualiza solo.
export const updatesEngine = (engine, model) =>
  engine?.meta.id === "llamacpp" &&
  engineState(engine).state === "ready" &&
  !!engine.build &&
  engine.build < (model?.min_llamacpp ?? 0);

// ¿Falta el modelo en ese motor? Una etiqueta de Ollama escrita a mano no se puede comprobar.
export function lacksSource(form, model, engineId = form.engine) {
  if (!model || isCloud(engineId)) return false;
  if (engineId === form.engine && (usesLocalFile(form) || form.customModel.trim())) return false;
  return !modelAvailableOn(model, engineId);
}

// --- Descarga -------------------------------------------------------------------------------
// ¿Está ya esa versión en la carpeta de InferBench? null si aún no se sabe.
export function isOnDisk(model, quant, files) {
  const source = model?.hf_gguf;
  if (!files || !source) return null;
  const folder = source.repo.replaceAll("/", "__").toLowerCase();
  const listed = source.files?.[quant]?.[0];
  const name = (listed?.split("/").pop() ?? source.file_template.replace("{quant}", quant)).toLowerCase();
  const stem = name.replace(/\.gguf$/, "");
  return files.some((f) => {
    const file = f.filename.toLowerCase();
    const matches = file === name || (source.multipart && file.startsWith(`${stem}-00001-of-`));
    return matches && f.path.toLowerCase().split(/[\\/]/).includes(folder);
  });
}

// GB que faltan por bajar para estas versiones. null si no se puede saber.
export function downloadGb(model, wanted, quants, files) {
  let total = 0;
  for (const quant of wanted) {
    const here = isOnDisk(model, quant, files);
    if (here) continue;
    const size = quants?.find((q) => q.quant === quant)?.size_gb;
    if (here === null || size == null) return null;
    total += size;
  }
  return total;
}

// --- Qué impide empezar ---------------------------------------------------------------------
export function samplingError(key, value) {
  if (value === "" || value == null) return false;
  const n = Number(value);
  return !Number.isFinite(n) || n < 0 || n > (key === "temperature" ? 2 : 1);
}

/*
  Motivos por los que no se puede empezar, en el orden en que conviene resolverlos. Cada uno es
  una clave de measure.missing.*
  ctx: { resolved, model, unknownModel, engine, quants, checking, keys, typedKey, serveActive, busy,
         measuringLoss }
*/
export function blockers(form, ctx) {
  const { resolved, model, unknownModel, engine, quants, checking, keys, typedKey, serveActive, busy, measuringLoss } = ctx;
  const cloud = isCloud(form.engine);
  const pending = missing(resolved);
  const has = (id) => pending.includes(id);
  const list = [
    busy && "running",
    has("model") && (cloud ? "cloudModel" : "model"),
    unknownModel && "unknownModel",
    !cloud && !usesLocalFile(form) && isImageModel(model) && "imageModel",
    lacksSource(form, model) && "source",
    !engineUsable(engine) && "engine",
    // Con el módulo de claves apagado no se sabe si hay: no se bloquea.
    cloud && keys && !keys[form.engine] && !typedKey?.trim() && "key",
    choosesVersion(form) && !!quants && !quants.some(runs) && "noFit",
    has("versions") && "versions",
    has("prompts") && "prompts",
    ["temperature", "top_p"].some((k) => samplingError(k, form.sampling[k])) && "sampling",
    has("options") && "options",
    !cloud && measuringLoss && "quality",
    !cloud && serveActive && "serve",
    choosesVersion(form) && !has("model") && checking && "checking",
  ];
  return list.filter(Boolean);
}

// Cuántas opciones del motor ha tocado la persona (las que cuentan para el resumen).
export const touchedOptions = (form) =>
  engineOptions(form.engine, "benchmark").filter((o) => {
    const v = form.options[o.key];
    return v !== "" && v != null && !optionError(o, v);
  }).length;
