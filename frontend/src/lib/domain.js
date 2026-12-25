// Vocabulario del dominio: lo que el backend llama de una forma técnica y la interfaz enseña
// siempre igual. Solo datos y funciones puras; los textos están en i18n/strings/domain.js.

// --- ¿Cabe este modelo? ---------------------------------------------------------------------
// tone: color semántico. rank: de mejor a peor, para ordenar.
export const VERDICTS = {
  ok: { tone: "ok", rank: 0, runs: true },
  api: { tone: "neutral", rank: 1, runs: true },
  moe: { tone: "ok", rank: 2, runs: true },
  partial: { tone: "warn", rank: 3, runs: true },
  cpu: { tone: "warn", rank: 4, runs: true },
  disk: { tone: "bad", rank: 5, runs: true },
  fail: { tone: "bad", rank: 6, runs: false },
  nofile: { tone: "neutral", rank: 7, runs: false },
};

export function verdictOf(status) {
  return VERDICTS[status] ? status : "unknown";
}

export const canRunStatus = (status) => VERDICTS[status]?.runs ?? false;
// Leer el modelo del disco a cada palabra «funciona», pero nadie lo usaría así.
export const isUsableStatus = (status) => canRunStatus(status) && status !== "disk";
export const verdictRank = (status) => VERDICTS[status]?.rank ?? 99;

// --- Versiones comprimidas (cuantizaciones) ---------------------------------------------------
const BITS = {
  F32: 32, F16: 16, BF16: 16, FP16: 16, none: 16,
  Q8_0: 8, fp8: 8, Q6_K: 6.5,
  Q5_K_M: 5.4, Q5_K_S: 5.4, Q5_1: 5.4, Q5_0: 5,
  Q4_K_M: 4.4, Q4_K_S: 4.4, Q4_1: 4.4, Q4_0: 4.4, awq: 4.4, gptq: 4.4, bitsandbytes: 4.4, eetq: 4.4,
  IQ4_NL: 4, IQ4_XS: 4,
  Q3_K_L: 3.6, Q3_K_M: 3.4, Q3_K_S: 3.2, IQ3_M: 3.2, IQ3_S: 3.2, IQ3_XS: 3.2, IQ3_XXS: 3.1,
  Q2_K: 2.6, IQ2_M: 2.4, IQ2_S: 2.2, IQ2_XS: 2.1, IQ2_XXS: 1.9, IQ1_M: 1.8, IQ1_S: 1.5,
};

export function quantBits(quant) {
  if (!quant) return null;
  const name = String(quant).toUpperCase();
  const known = BITS[quant] ?? BITS[name] ?? BITS[name.toLowerCase()];
  if (known != null) return known;
  // Las que no están en la tabla (Q4_K_XL, Q2_K_L…): los bits que dice el nombre. Las que
  // empiezan por I o T gastan justo esos; las demás, algo más.
  const m = name.match(/^([IT])?Q(\d)/);
  if (m) return Number(m[2]) + (m[1] ? 0 : 0.4);
  return name === "MXFP4" ? 4.4 : null;
}

// Nivel en lenguaje llano: original | nearLossless | veryHigh | high | balanced | reduced | minimal
export function quantLevel(quant) {
  const bits = quantBits(quant);
  if (bits == null) return "unknown";
  if (bits >= 16) return "original";
  if (bits >= 8) return "nearLossless";
  if (bits >= 6) return "veryHigh";
  if (bits >= 5) return "high";
  if (bits > 4) return "balanced";
  if (bits >= 3) return "reduced";
  return "minimal";
}

export const RECOMMENDED_QUANT = "Q4_K_M";
// Con qué se calcula «¿funciona en tu equipo?» cuando no se ha elegido nada. Es la compresión
// que usa Medir por defecto: si cada pantalla supusiera otra, el mismo modelo saldría como
// «va fluido» en una y «va lento» en la siguiente.
export const DEFAULT_COMPAT = { quant: RECOMMENDED_QUANT, kvCache: "q8_0", contextLen: 4096 };
// Por debajo de Q4_K_M la pérdida medida deja de compensar el ahorro (mismo piso que el backend).
export const isBelowQualityFloor = (quant) => {
  const bits = quantBits(quant);
  return bits != null && bits < 4.4;
};

// --- Motores ----------------------------------------------------------------------------------
// group: recommended (se instala solo) | external (programa aparte) | docker | cloud
// source: qué campo del catálogo necesita el modelo para poder usarse en ese motor.
export const ENGINES = {
  llamacpp: { name: "llama.cpp", group: "recommended", source: "hf_gguf", localFiles: true, sweep: true, kv: true },
  stablediffusion: { name: "stable-diffusion.cpp", group: "recommended", source: "hf_gguf", image: true, benchmark: false },
  ollama: { name: "Ollama", group: "external", source: "ollama_tag" },
  vllm: { name: "vLLM", group: "docker", source: "hf_repo", speculative: true },
  sglang: { name: "SGLang", group: "docker", source: "hf_repo", speculative: true },
  tgi: { name: "HF TGI", group: "docker", source: "hf_repo" },
  openai: { name: "OpenAI", group: "cloud", key: "openai", modelExample: "gpt-6-luna" },
  anthropic: { name: "Anthropic", group: "cloud", key: "anthropic", modelExample: "claude-haiku-5-5" },
  openrouter: { name: "OpenRouter", group: "cloud", key: "openrouter", modelExample: "qwen/qwen3.8-27b" },
  nvidia: { name: "NVIDIA NIM", group: "cloud", key: "nvidia", modelExample: "nvidia/nemotron-3.5-lightning-30b-a3b" },
};
export const ENGINE_GROUPS = ["recommended", "external", "docker", "cloud"];

export const isCloud = (engineId) => ENGINES[engineId]?.group === "cloud";
export const engineReady = (engine) =>
  isCloud(engine?.meta?.id) || !!engine?.runtimes?.some((r) => r.ready);

// ¿Está este modelo del catálogo disponible para el motor?
export function modelAvailableOn(model, engineId) {
  const source = ENGINES[engineId]?.source;
  return !source || !!model?.[source];
}

export const isImageModel = (model) => model?.modality === "image";
export const hasVision = (model) => !!model?.tags?.includes("vision");

// --- Preguntas de la prueba -------------------------------------------------------------------
// El backend no las lista por la API: `domain.test.js` compara esta tabla con prompts.json.
// default: las que se marcan solas (el conjunto recomendado).
export const PROMPTS = [
  { id: "chat", group: "language", difficulty: "easy", default: true },
  { id: "summary", group: "language", difficulty: "medium", default: true },
  { id: "instructions", group: "language", difficulty: "hard", default: true },
  { id: "translation-traps", group: "language", difficulty: "expert" },
  { id: "instructions-strict", group: "language", difficulty: "expert" },
  { id: "edit-precision", group: "language", difficulty: "expert" },
  { id: "reasoning", group: "reasoning", difficulty: "medium", default: true },
  { id: "logic", group: "reasoning", difficulty: "hard", default: true },
  { id: "logic-grid", group: "reasoning", difficulty: "expert" },
  { id: "truth-tellers", group: "reasoning", difficulty: "expert" },
  { id: "state-tracking", group: "reasoning", difficulty: "expert" },
  { id: "scheduling", group: "reasoning", difficulty: "expert" },
  { id: "altered-classics", group: "reasoning", difficulty: "expert" },
  { id: "policy-rules", group: "reasoning", difficulty: "expert" },
  { id: "math-multistep", group: "reasoning", difficulty: "expert" },
  { id: "math-competition", group: "reasoning", difficulty: "expert" },
  { id: "probability", group: "reasoning", difficulty: "expert" },
  { id: "table-analysis", group: "reasoning", difficulty: "expert" },
  { id: "code", group: "code", difficulty: "medium", default: true, runsCode: true },
  { id: "code-hard", group: "code", difficulty: "hard", runsCode: true },
  { id: "json-extract", group: "code", difficulty: "hard" },
  { id: "code-parser", group: "code", difficulty: "expert", runsCode: true },
  { id: "code-cache", group: "code", difficulty: "expert", runsCode: true },
  { id: "code-debug", group: "code", difficulty: "expert", runsCode: true },
  { id: "code-graph", group: "code", difficulty: "expert", runsCode: true },
  { id: "code-sql", group: "code", difficulty: "expert", runsCode: true },
  { id: "tool-calling", group: "code", difficulty: "expert" },
  { id: "json-nested", group: "code", difficulty: "expert" },
  { id: "unanswerable", group: "trust", difficulty: "hard" },
  { id: "false-premise", group: "trust", difficulty: "expert" },
  { id: "grounded-answers", group: "trust", difficulty: "expert" },
  { id: "error-finding", group: "trust", difficulty: "expert" },
  { id: "prompt-injection", group: "trust", difficulty: "expert" },
  { id: "long-context", group: "context", difficulty: "hard", default: true },
  { id: "long-context-count", group: "context", difficulty: "hard" },
  { id: "long-context-multihop", group: "context", difficulty: "expert" },
  { id: "long-context-updates", group: "context", difficulty: "expert" },
  { id: "vision-scene", group: "vision", difficulty: "medium", vision: true },
  { id: "vision-count", group: "vision", difficulty: "medium", vision: true },
  { id: "vision-chart", group: "vision", difficulty: "expert", vision: true },
  { id: "vision-receipt", group: "vision", difficulty: "expert", vision: true },
  { id: "vision-grid", group: "vision", difficulty: "expert", vision: true },
];
export const PROMPT_GROUPS = ["language", "reasoning", "code", "trust", "context", "vision"];
export const DEFAULT_PROMPTS = PROMPTS.filter((p) => p.default).map((p) => p.id);
// El examen exigente: solo el tramo experto, para saber hasta dónde llega un modelo.
export const EXPERT_PROMPTS = PROMPTS.filter((p) => p.difficulty === "expert").map((p) => p.id);
const PROMPT_ORDER = new Map(PROMPTS.map((p, i) => [p.id, i]));
export const sortPrompts = (ids) =>
  [...ids].sort((a, b) => (PROMPT_ORDER.get(a) ?? 99) - (PROMPT_ORDER.get(b) ?? 99));

// --- Usos de un modelo, a partir de las etiquetas del catálogo ----------------------------------
export const MODEL_USES = ["chat", "code", "reasoning", "vision", "multilingual", "math", "image"];
export function modelUses(model) {
  if (isImageModel(model)) return ["image"];
  return MODEL_USES.filter((u) => model?.tags?.includes(u));
}

// --- Estados de una prueba ----------------------------------------------------------------------
export const RUN_STATUS_TONE = {
  running: "accent",
  done: "ok",
  error: "bad",
  cancelled: "neutral",
  interrupted: "warn",
};
export const runStatusOf = (status) => (RUN_STATUS_TONE[status] ? status : "unknown");

// Nota 0-100 → tono, para acompañar la cifra (nunca sustituirla).
export function scoreTone(score) {
  if (score == null) return "neutral";
  if (score >= 80) return "ok";
  if (score >= 50) return "warn";
  return "bad";
}

// % de palabras en las que coincide con la referencia → cuánto se nota la compresión.
export function damageLevel(sameTopPct) {
  if (sameTopPct == null) return "unknown";
  if (sameTopPct >= 95) return "imperceptible";
  if (sameTopPct >= 90) return "slight";
  if (sameTopPct >= 80) return "noticeable";
  return "severe";
}
export const DAMAGE_TONE = {
  imperceptible: "ok",
  slight: "ok",
  noticeable: "warn",
  severe: "bad",
  unknown: "neutral",
};
