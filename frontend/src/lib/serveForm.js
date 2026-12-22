// Cargar un modelo en Usar, y el formulario para crear imágenes. Puro, sin React.
import { canRunStatus, isImageModel } from "./domain.js";
import { buildGenerateBody } from "./benchmarkConfig.js";

export const EMPTY_LOAD = { model: null, quant: "", context: "" };
export const MIN_CONTEXT = 256;

// null si vale o está vacío; si no, los límites que incumple.
export function contextError(value, model) {
  if (value === "" || value == null) return null;
  const n = Number(value);
  const max = model?.max_ctx || 131072;
  return Number.isInteger(n) && n >= MIN_CONTEXT && n <= max ? null : { min: MIN_CONTEXT, max };
}

// Vacío = automático: lo decide el backend según la memoria libre.
export function buildLoadBody({ quant, context }, model) {
  const image = isImageModel(model);
  return {
    model_id: model.id,
    engine: image ? "stablediffusion" : "llamacpp",
    quant: image ? null : quant || null,
    context: image || context === "" || context == null ? null : Number(context),
  };
}

export const usableQuants = (quants) => (quants ?? []).filter((q) => canRunStatus(q.status));

// Por qué no se ha podido cargar: clave de use.failure.*, o null si no es conocido.
const FAILURES = [
  [/Load cancelled/i, "cancelled"],
  [/exited unexpectedly/i, "exited"],
  [/did not (respond|become ready)|timed? ?out/i, "timeout"],
  [/not found|404|no such file/i, "missing"],
  [/connect|getaddrinfo|network|download/i, "download"],
  [/memory|VRAM|alloc/i, "memory"],
];
export const loadFailure = (message) => FAILURES.find(([re]) => re.test(message || ""))?.[1] ?? null;

// --- Imágenes -----------------------------------------------------------------------------------
// Vacío = lo que recomienda el modelo.
export const EMPTY_IMAGE = {
  prompt: "",
  negative: "",
  steps: "",
  cfg: "",
  size: "model", // "model" | "512x768"… | "custom"
  width: "",
  height: "",
  seedMode: "random",
  seed: "",
  sampler: "",
};
export const SIZES = ["512x512", "768x768", "1024x1024", "512x768", "768x512", "768x1024", "1024x768"];
export const shapeOf = (width, height) => (width === height ? "square" : width > height ? "landscape" : "portrait");
// Los que admite sd-server (su `--help`). Vacío = el que elija según el modelo.
export const SAMPLERS = [
  "euler",
  "euler_a",
  "heun",
  "dpm2",
  "dpm++2s_a",
  "dpm++2m",
  "dpm++2mv2",
  "ipndm",
  "ipndm_v",
  "lcm",
  "ddim_trailing",
  "tcd",
  "res_multistep",
  "res_2s",
  "er_sde",
];

export const IMAGE_LIMITS = {
  steps: { min: 1, max: 150, integer: true },
  cfg: { min: 0, max: 30 },
  width: { min: 64, max: 2048, integer: true, step: 64 },
  height: { min: 64, max: 2048, integer: true, step: 64 },
  seed: { min: 0, max: 2147483647, integer: true },
};

export function limitError(value, { min, max, integer, step }) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) return "range";
  return step && n % step ? "step" : null;
}

// { campo: "range" | "step" } de lo que no se puede enviar.
export function imageErrors(form) {
  const active = ["steps", "cfg", ...(form.size === "custom" ? ["width", "height"] : [])];
  const errors = {};
  for (const field of active) {
    if (form[field] === "" || form[field] == null) continue;
    const error = limitError(form[field], IMAGE_LIMITS[field]);
    if (error) errors[field] = error;
  }
  if (form.seedMode === "fixed") {
    const error = form.seed === "" ? "range" : limitError(form.seed, IMAGE_LIMITS.seed);
    if (error) errors.seed = error;
  }
  return errors;
}

export function imageBody(form) {
  const [width, height] =
    form.size === "custom" ? [form.width, form.height] : form.size === "model" ? ["", ""] : form.size.split("x");
  return buildGenerateBody({
    prompt: form.prompt,
    negative: form.negative,
    seed: form.seedMode === "fixed" ? form.seed : "",
    steps: form.steps,
    cfg: form.cfg,
    width,
    height,
    sampler: form.sampler,
  });
}

// Al cambiar de modelo, lo que se afinó para el anterior no vale: 4 pasos en uno son 20 en otro.
export const resetForModel = (form) => ({ ...EMPTY_IMAGE, prompt: form.prompt, negative: form.negative });

// Las imágenes solo viven en memoria: se guarda un número razonable.
export const GALLERY_LIMIT = 24;
export const addImage = (images, image) => [image, ...images].slice(0, GALLERY_LIMIT);
