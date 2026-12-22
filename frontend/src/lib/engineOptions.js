// Opciones de cada motor, como datos. Cada motor lee las suyas y NO son intercambiables: aquí
// solo están las que el backend lee de verdad en cada sitio.
//   benchmark = al medir · start = al arrancar el motor a mano.
// Los textos están en i18n/strings/options.js (options.<clave>.label / .help).
//
// type: toggle (automático / sí / no) | number | choice | text
// Vacío o null = automático: no se envía y decide InferBench.

const KV_TYPES = ["f16", "q8_0", "q5_1", "q5_0", "q4_1", "iq4_nl", "q4_0"];

const contextLen = { key: "contextLen", type: "number", min: 256, max: 131072, step: 256 };

const SPECULATIVE = [
  { key: "specMethod", type: "choice", options: ["dflash", "eagle"], group: "speculative" },
  { key: "specDraftModel", type: "text", group: "speculative", needs: "specMethod" },
  { key: "specNumTokens", type: "number", min: 1, max: 64, group: "speculative", needs: "specMethod" },
];

export const ENGINE_OPTIONS = {
  llamacpp: {
    benchmark: [
      contextLen,
      { key: "flashAttn", type: "toggle" },
      { key: "mlock", type: "toggle" },
      { key: "noMmap", type: "toggle" },
      { key: "swaFull", type: "toggle" },
      { key: "threads", type: "number", min: 1, max: 512 },
      { key: "batchSize", type: "number", min: 64, max: 32768, step: 64 },
      { key: "ubatchSize", type: "number", min: 64, max: 8192, step: 64 },
      { key: "cacheReuse", type: "number", min: 0, max: 131072 },
    ],
    start: [
      contextLen,
      { key: "ngl", type: "number", min: 0, max: 999 },
      { key: "kvCache", type: "choice", options: KV_TYPES },
      { key: "moeOffload", type: "number", min: 0, max: 1000 },
      { key: "flashAttn", type: "toggle" },
      { key: "mlock", type: "toggle" },
      { key: "noMmap", type: "toggle" },
      { key: "threads", type: "number", min: 1, max: 512 },
      { key: "mmproj", type: "text" },
    ],
  },
  ollama: {
    benchmark: [], // usa el programa Ollama tal como esté configurado
    start: [
      { key: "flashAttn", type: "toggle" },
      { key: "kvCache", type: "choice", options: ["f16", "q8_0", "q4_0"] },
      { key: "numParallel", type: "number", min: 1, max: 64 },
    ],
  },
  vllm: {
    benchmark: [
      contextLen,
      { key: "gpuMemUtil", type: "number", min: 0.1, max: 1, step: 0.05 },
      { key: "maxNumSeqs", type: "number", min: 1, max: 1024 },
      { key: "prefixCaching", type: "toggle" },
      { key: "enforceEager", type: "toggle" },
      ...SPECULATIVE,
    ],
    start: [
      contextLen,
      { key: "quant", type: "choice", options: ["fp8", "awq", "gptq", "bitsandbytes"] },
      { key: "kvCache", type: "choice", options: ["auto", "fp8"] },
      { key: "gpuMemUtil", type: "number", min: 0.1, max: 1, step: 0.05 },
      { key: "maxNumSeqs", type: "number", min: 1, max: 1024 },
      { key: "prefixCaching", type: "toggle" },
      { key: "enforceEager", type: "toggle" },
      ...SPECULATIVE,
    ],
  },
  sglang: {
    benchmark: [
      contextLen,
      { key: "memFraction", type: "number", min: 0.1, max: 1, step: 0.05 },
      { key: "chunkedPrefill", type: "number", min: 128, max: 65536, step: 128 },
      { key: "torchCompile", type: "toggle" },
      ...SPECULATIVE,
    ],
    start: [
      contextLen,
      { key: "quant", type: "choice", options: ["fp8", "awq", "gptq"] },
      { key: "memFraction", type: "number", min: 0.1, max: 1, step: 0.05 },
      { key: "chunkedPrefill", type: "number", min: 128, max: 65536, step: 128 },
      { key: "torchCompile", type: "toggle" },
      ...SPECULATIVE,
    ],
  },
  tgi: {
    benchmark: [
      contextLen,
      { key: "numShard", type: "number", min: 1, max: 16 },
      { key: "maxBatchPrefill", type: "number", min: 256, max: 131072, step: 256 },
    ],
    start: [
      contextLen,
      { key: "quant", type: "choice", options: ["fp8", "awq", "gptq", "bitsandbytes", "eetq"] },
      { key: "numShard", type: "number", min: 1, max: 16 },
      { key: "maxBatchPrefill", type: "number", min: 256, max: 131072, step: 256 },
    ],
  },
};

export const engineOptions = (engineId, where) => ENGINE_OPTIONS[engineId]?.[where] ?? [];

const isEmpty = (v) => v === "" || v == null;

// null si vale; si no, la clave del error en options.error.*
export function optionError(option, value) {
  if (isEmpty(value) || option.type !== "number") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < option.min || n > option.max) return "range";
  if ((option.step ?? 1) >= 1 && !Number.isInteger(n)) return "integer";
  return null;
}

// Valores del formulario → engine_opts: sin lo que está en automático ni lo que no aplica.
export function toEngineOpts(engineId, where, values = {}) {
  const out = {};
  for (const option of engineOptions(engineId, where)) {
    const value = values[option.key];
    if (isEmpty(value) || (option.needs && isEmpty(values[option.needs]))) continue;
    out[option.key] = option.type === "number" ? Number(value) : value;
  }
  // El método sin su modelo pequeño no arranca.
  if (out.specMethod && !out.specDraftModel) {
    delete out.specMethod;
    delete out.specNumTokens;
  }
  return out;
}

export const hasOptionErrors = (engineId, where, values = {}) =>
  engineOptions(engineId, where).some((o) => optionError(o, values[o.key]));
