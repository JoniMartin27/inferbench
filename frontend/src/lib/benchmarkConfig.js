// Traducción entre el formulario de Medir y el cuerpo que espera el backend, en los dos
// sentidos. Módulo puro, para probarlo con `node --test`.
import { DEFAULT_PROMPTS, ENGINES, RECOMMENDED_QUANT, hasVision, isCloud } from "./domain.js";
import { engineOptions, hasOptionErrors, toEngineOpts } from "./engineOptions.js";

// Compresión de la memoria de conversación. Solo existe así en llama.cpp.
export const COMPRESSION_KV = {
  quality: { kvK: "f16", kvV: "f16", nkvo: false },
  balanced: { kvK: "q8_0", kvV: "q8_0", nkvo: false },
  compressed: { kvK: "q8_0", kvV: "iq4_nl", nkvo: false },
  aggressive: { kvK: "q4_0", kvV: "q4_0", nkvo: false },
  extreme: { kvK: "q4_0", kvV: "q4_0", nkvo: true },
};
export const COMPRESSIONS = Object.keys(COMPRESSION_KV);
export const DEFAULT_SAMPLING = { temperature: 0.7, top_p: 0.95 };

export const EMPTY_FORM = {
  engine: "llamacpp",
  model: null, // id del catálogo
  local: null, // { path, filename, quant, mmproj, params_b… } de /api/models/local
  customModel: "", // nombre del modelo en un motor de la nube o etiqueta de Ollama
  quant: RECOMMENDED_QUANT,
  compare: false, // medir varias versiones
  compareQuants: [],
  prompts: DEFAULT_PROMPTS,
  compression: "balanced",
  options: {}, // claves de lib/engineOptions.js
  sampling: DEFAULT_SAMPLING,
  keepAlive: false,
  judge: { mode: "heuristic", engine: "openai", model: "" },
  notes: "",
};

// El nombre del fichero distingue dos GGUF de la misma arquitectura en Resultados.
export function localModelId(local) {
  const name = String(local?.filename || local?.path || "").split(/[\\/]/).pop();
  return name.replace(/\.gguf$/i, "") || "local";
}

// Modelo tal como se envía y se guarda.
export function formModelId(form) {
  if (isCloud(form.engine)) return form.customModel.trim();
  if (form.engine === "ollama" && form.customModel.trim()) return form.customModel.trim();
  if (form.local && ENGINES[form.engine]?.localFiles) return localModelId(form.local);
  return form.model;
}

const usesLocal = (form) => !!form.local && !!ENGINES[form.engine]?.localFiles;

// Comparar versiones solo tiene sentido con un modelo del catálogo en llama.cpp: un fichero
// local es siempre el mismo, y Ollama y la nube ignoran la versión pedida.
export const canCompareVersions = (form) => !!ENGINES[form.engine]?.sweep && !usesLocal(form);
export const isComparing = (form) => form.compare && canCompareVersions(form);

// ¿Puede ver imágenes lo que se ha elegido?
export function canSee(form, catalogModel) {
  if (isCloud(form.engine)) return true;
  if (usesLocal(form)) return !!form.local.mmproj;
  return form.engine === "llamacpp" && hasVision(catalogModel);
}

// Qué falta para poder lanzar: claves de measure.missing.*, en el orden del formulario.
export function missing(form) {
  const out = [];
  if (!formModelId(form)) out.push("model");
  if (isComparing(form) && form.compareQuants.length < 2) out.push("versions");
  if (!form.prompts.length) out.push("prompts");
  if (hasOptionErrors(form.engine, "benchmark", form.options)) out.push("options");
  return out;
}

function judgeBody(judge) {
  // La clave NUNCA se envía aquí: el backend la guardaría en claro en el historial. Usa la
  // que haya en el llavero del sistema.
  if (judge?.mode === "api") return { mode: "api", engine: judge.engine, model: judge.model.trim() };
  return { mode: judge?.mode || "heuristic" };
}

function engineOptsBody(form) {
  const opts = toEngineOpts(form.engine, "benchmark", form.options);
  if (!ENGINES[form.engine]?.kv) return opts;
  const kv = COMPRESSION_KV[form.compression] || COMPRESSION_KV.balanced;
  return { ...opts, kvCacheK: kv.kvK, kvCacheV: kv.kvV, nkvo: kv.nkvo };
}

// Cuerpo de POST /api/benchmark/run. La comparación usa el mismo como `base`: si se construyera
// aparte, se quedaría sin las opciones que se vayan añadiendo aquí.
export function buildRunBody(form) {
  const cloud = isCloud(form.engine);
  return {
    engine: form.engine,
    model: formModelId(form),
    // La nube no tiene versión que elegir; vacío para no apuntar una falsa.
    quant: cloud ? "" : usesLocal(form) ? form.local.quant || "" : form.quant,
    prompts: form.prompts,
    auto: !cloud,
    keep_alive: !cloud && !!form.keepAlive,
    local_path: usesLocal(form) ? form.local.path : null,
    sampling: { ...DEFAULT_SAMPLING, ...form.sampling },
    engine_opts: cloud ? {} : engineOptsBody(form),
    judge: judgeBody(form.judge),
    notes: form.notes.trim(),
  };
}

export const buildSweepBase = (form) => ({ ...buildRunBody(form), keep_alive: false });

export function compressionFromOpts(opts = {}) {
  const hit = Object.entries(COMPRESSION_KV).find(
    ([, kv]) => kv.kvK === opts.kvCacheK && kv.kvV === opts.kvCacheV && kv.nkvo === !!opts.nkvo,
  );
  return hit?.[0] ?? null;
}

// Vuelta: formulario a partir de una prueba guardada (`opts_json`), para repetirla. Las
// opciones guardadas incluyen las que eligió InferBench: solo se recupera el contexto si
// quien repite lo pide (`exact`), porque fijarlo todo impediría adaptarse a la memoria libre.
export function formFromBody(body, { exact = false } = {}) {
  const cloud = isCloud(body.engine);
  const form = { ...EMPTY_FORM, engine: body.engine };
  if (body.local_path) {
    form.local = {
      path: body.local_path,
      filename: body.local_path.split(/[\\/]/).pop(),
      quant: body.quant || null,
    };
  } else if (cloud) form.customModel = body.model || "";
  else form.model = body.model || null;
  if (body.quant) form.quant = body.quant;
  if (body.prompts?.length) form.prompts = body.prompts;
  if (body.sampling) form.sampling = { ...DEFAULT_SAMPLING, ...body.sampling };
  if (body.judge?.mode) form.judge = { ...EMPTY_FORM.judge, ...pickJudge(body.judge) };
  form.keepAlive = !!body.keep_alive;
  form.notes = String(body.notes || "").replace(/^\[sweep [^\]]*\]\s*/, "");
  const opts = body.engine_opts || {};
  form.compression = compressionFromOpts(opts) || EMPTY_FORM.compression;
  if (exact) {
    form.options = Object.fromEntries(
      engineOptions(body.engine, "benchmark")
        .filter((o) => opts[o.key] != null)
        .map((o) => [o.key, opts[o.key]]),
    );
  }
  return form;
}

const pickJudge = ({ mode, engine, model }) => ({
  mode,
  engine: engine || EMPTY_FORM.judge.engine,
  model: model || "",
});

// Identificador del barrido al que pertenece una prueba, o null.
export const sweepIdOf = (notes) => /^\[sweep ([^\]\s]+)/.exec(notes || "")?.[1] ?? null;

// Cuerpo de POST /api/serve/generate. Lo que no se ha tocado se omite, para que el backend
// use los valores del propio modelo.
export function buildGenerateBody({ prompt, negative = "", seed, steps, cfg, width, height, sampler }) {
  const n = Number.parseInt(seed, 10);
  const body = {
    prompt: prompt.trim(),
    negative_prompt: negative.trim(),
    seed: Number.isFinite(n) ? n : -1,
  };
  for (const [k, v] of Object.entries({ steps, cfg_scale: cfg, width, height })) {
    if (v !== "" && v != null && Number.isFinite(Number(v))) body[k] = Number(v);
  }
  if (sampler?.trim()) body.sampler = sampler.trim();
  return body;
}
