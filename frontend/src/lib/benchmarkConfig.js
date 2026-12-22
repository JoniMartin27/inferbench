// Traducción entre el formulario de Benchmark y el cuerpo que espera el backend, en los dos
// sentidos. Módulo puro (sin React) para poder probarlo con `node --test`.

export const CTX_MIN = 256;
export const CTX_MAX = 131072;

// Opciones de KV-cache de cada preset de compresión de la UI.
export const COMPRESSION_KV = {
  quality: { kvK: "f16", kvV: "f16", nkvo: false },
  balanced: { kvK: "q8_0", kvV: "q8_0", nkvo: false },
  compressed: { kvK: "q8_0", kvV: "iq4_nl", nkvo: false },
  aggressive: { kvK: "q4_0", kvV: "q4_0", nkvo: false },
  extreme: { kvK: "q4_0", kvV: "q4_0", nkvo: true },
};

// "" = automático. Mismo rango que valida el backend.
export function isContextValid(value) {
  if (value === "" || value == null) return true;
  const n = Number(value);
  return Number.isInteger(n) && n >= CTX_MIN && n <= CTX_MAX;
}

// El nombre del fichero distingue dos GGUF de la misma arquitectura en el Historial.
export function localModelId(localModel) {
  const name = String(localModel?.filename || localModel?.path || "").split(/[\\/]/).pop();
  return name.replace(/\.gguf$/i, "") || "local";
}

function judgeBody(mode, judge) {
  if (mode !== "api") return { mode };
  return {
    mode: "api",
    engine: judge.engine,
    model: judge.model,
    base_url: judge.base_url || null,
    api_key: judge.api_key || null,
  };
}

function engineOptsBody(form) {
  const kv = COMPRESSION_KV[form.compression] || COMPRESSION_KV.balanced;
  const opts = { kvCacheK: kv.kvK, kvCacheV: kv.kvV, nkvo: kv.nkvo, swaFull: false };
  if (form.customCtx) opts.contextLen = Number(form.customCtx);
  if (form.dflash && form.dflashDraft?.trim()) {
    opts.specMethod = "dflash";
    opts.specDraftModel = form.dflashDraft.trim();
    opts.specNumTokens = Number(form.dflashTokens) || 16;
  }
  return opts;
}

// Cuerpo de POST /api/benchmark/run. El barrido usa el mismo como `base`: si se construye
// aparte, se queda sin las opciones que se vayan añadiendo aquí.
export function buildRunBody(form, notes = "") {
  const { isApi, localModel } = form;
  return {
    engine: form.engine,
    model: isApi ? form.apiModel.trim() : localModel ? localModelId(localModel) : form.model,
    // Una API no tiene cuantización que elegir; vacío para no apuntar una falsa.
    quant: isApi ? "" : form.quant,
    prompts: form.prompts,
    auto: !isApi,
    keep_alive: !isApi && !!form.keepAlive,
    api_key: form.apiKey || null,
    local_path: !isApi && localModel ? localModel.path : null,
    engine_opts: isApi ? {} : engineOptsBody(form),
    judge: judgeBody(form.judgeMode, form.judgeApi),
    notes,
  };
}

export function buildSweepBase(form, notes = "") {
  return { ...buildRunBody(form, notes), keep_alive: false };
}

export function compressionFromOpts(opts = {}) {
  const hit = Object.entries(COMPRESSION_KV).find(
    ([, kv]) =>
      kv.kvK === opts.kvCacheK && kv.kvV === opts.kvCacheV && kv.nkvo === !!opts.nkvo
  );
  return hit?.[0] ?? null;
}

// Vuelta: campos del formulario a partir del cuerpo de un run en marcha. Solo trae lo que el
// cuerpo dice; `/active` da menos que lo que se envió, y lo que falte se deja como esté.
export function formFromBody(body, { isApi = false } = {}) {
  const form = { engine: body.engine };
  if (isApi) form.apiModel = body.model;
  else if (body.local_path) {
    form.localModel = {
      path: body.local_path,
      filename: body.local_path.split(/[\\/]/).pop(),
      quant: body.quant,
    };
  } else {
    form.localModel = null;
    form.model = body.model;
  }
  if (body.quant) form.quant = body.quant;
  if (body.prompts) form.prompts = body.prompts;
  if (body.keep_alive != null) form.keepAlive = body.keep_alive;
  const opts = body.engine_opts;
  if (opts) {
    const compression = compressionFromOpts(opts);
    if (compression) form.compression = compression;
    form.customCtx = opts.contextLen ? String(opts.contextLen) : "";
    form.dflash = opts.specMethod === "dflash";
    if (opts.specDraftModel) form.dflashDraft = opts.specDraftModel;
    if (opts.specNumTokens) form.dflashTokens = opts.specNumTokens;
  }
  if (body.judge?.mode) form.judgeMode = body.judge.mode;
  return form;
}

// Cuerpo de POST /api/serve/generate. Lo que el usuario no ha tocado y el modelo no declara
// se omite, para que el backend use los valores del propio modelo.
export function buildGenerateBody({ prompt, negative, seed, steps, cfg, width, height }) {
  const n = Number.parseInt(seed, 10);
  const body = {
    prompt: prompt.trim(),
    negative_prompt: negative.trim(),
    seed: Number.isFinite(n) ? n : -1,
  };
  const optional = { steps, cfg_scale: cfg, width, height };
  for (const [k, v] of Object.entries(optional)) {
    if (v !== "" && v != null && Number.isFinite(Number(v))) body[k] = Number(v);
  }
  return body;
}
