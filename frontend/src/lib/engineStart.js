// Arrancar y detener un motor a mano: qué se pide, qué se envía y de qué depende pararlo.
import { engineOptions, optionError, toEngineOpts } from "./engineOptions.js";
import { detailText, isNetworkError, translateDetail } from "./errors.js";
import { cleanPath } from "./folders.js";

// Qué modelo lee cada motor al arrancar. Ollama no lee ninguno: arranca su servicio y ya.
export function startModelKind(engineId) {
  if (engineId === "llamacpp") return "gguf";
  if (["vllm", "sglang", "tgi"].includes(engineId)) return "repo";
  return "none";
}

// «CLAVE=valor» por línea. Devuelve los números de las líneas que no se entienden.
export function parseEnv(text) {
  const env = {};
  const badLines = [];
  String(text || "")
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (!line.trim() || line.trim().startsWith("#")) return;
      const m = line.match(/^\s*([A-Za-z_]\w*)\s*=(.*)$/);
      if (m) env[m[1]] = m[2].trim();
      else badLines.push(i + 1);
    });
  return { env, badLines };
}

// { model?, port?, env?, options? } con la clave del error; vacío si se puede arrancar.
export function startErrors(engineId, { model = "", port = "", env = "", options = {} }) {
  const errors = {};
  const kind = startModelKind(engineId);
  if (kind !== "none" && !cleanPath(model)) errors.model = kind === "gguf" ? "noFile" : "noRepo";
  else if (kind === "gguf" && !/\.gguf$/i.test(cleanPath(model))) errors.model = "notGguf";
  if (port !== "" && port != null) {
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) errors.port = "port";
  }
  if (parseEnv(env).badLines.length) errors.env = "env";
  if (engineOptions(engineId, "start").some((o) => optionError(o, options[o.key]))) {
    errors.options = "options";
  }
  return errors;
}

export function buildStartBody(engineId, form) {
  const { runtime, model = "", port, gpu = true, env = "", options = {} } = form;
  const kind = startModelKind(engineId);
  const engine_opts = toEngineOpts(engineId, "start", options);
  if (kind === "repo") engine_opts.hf_model_id = cleanPath(model);
  return {
    model_path: kind === "gguf" ? cleanPath(model) : null,
    port: port === "" || port == null ? null : Number(port),
    gpu,
    runtime: runtime || null,
    engine_opts,
    extra_env: parseEnv(env).env,
  };
}

/*
  Qué se rompe si se detiene el motor (el backend no lo impide).
  active: /api/benchmark/active. serve: /api/serve/status. config: cuerpo de la prueba que
  sigue esta ventana (un barrido no dice su motor en `active`).
*/
export function stopDependencies(engineId, { active, serve, config } = {}) {
  const out = [];
  const sweeping = active?.sweep && !active.sweep.completed;
  if (active?.runs?.some((r) => r.engine === engineId) || (sweeping && config?.engine === engineId)) {
    out.push("benchmark");
  }
  const loading = ["downloading", "starting"].includes(serve?.phase);
  if (serve?.engine === engineId && (serve.served || loading)) out.push("serve");
  return out;
}

// Lo que no se sabe traducir viene del backend en inglés: se explica en el idioma de la
// interfaz y el original queda como detalle técnico.
export function explainError(err, t, generic) {
  if (isNetworkError(err)) return { text: t("errors.offline") };
  const message = err?.message || String(err || "");
  const http = message.match(/^HTTP \d+[^:]*:\s*([\s\S]*)$/);
  const raw = (http ? detailText(http[1]) : message).slice(0, 240);
  const known = translateDetail(raw, t);
  return known !== raw ? { text: known } : { text: generic, detail: raw || null };
}
