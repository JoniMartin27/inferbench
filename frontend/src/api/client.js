// Cliente HTTP del backend. Es el ÚNICO sitio que hace `fetch` a la API.
// 127.0.0.1 y no localhost: en Windows, localhost prueba antes IPv6 y suma ~250 ms por conexión.
export const API_BASE = import.meta.env?.VITE_API_BASE ?? "http://127.0.0.1:7777";

async function request(path, { signal, ...opts } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    signal,
    ...opts,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const err = new Error(`HTTP ${res.status} ${path}: ${text}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

const get = (path) => request(path);
const send = (method, path, body) =>
  request(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
const id = encodeURIComponent;

function query(params) {
  const clean = Object.entries(params).filter(([, v]) => v != null && v !== "");
  return new URLSearchParams(clean).toString();
}

export const api = {
  health: () => get("/api/health"),
  hardware: () => get("/api/hardware"),

  modules: () => get("/api/modules"),
  setModule: (moduleId, enabled) => send("PUT", `/api/modules/${id(moduleId)}`, { enabled }),

  engines: () => get("/api/engines"),
  startEngine: (engineId, body) => send("POST", `/api/engines/${id(engineId)}/start`, body),
  stopEngine: (engineId) => send("POST", `/api/engines/${id(engineId)}/stop`),
  engineLogs: (engineId, tail = 300) => get(`/api/engines/${id(engineId)}/logs?tail=${tail}`),

  models: () => get("/api/models"),
  // Todo Hugging Face. `hubAdd` lee un repositorio y lo guarda en la lista de modelos.
  hubSearch: ({ q, sort, min, max, cursor }, signal) =>
    request(`/api/models/hub/search?${query({ q, sort, min_b: min, max_b: max, cursor })}`, { signal }),
  hubAdd: (repo) => send("POST", "/api/models/hub", { repo }),
  hubRemove: (modelId) => send("DELETE", `/api/models/hub/${id(modelId)}`),
  // `refresh` relee todas las cabeceras GGUF (varios segundos). Solo desde «Volver a buscar».
  localModels: (refresh = false) => get(`/api/models/local${refresh ? "?refresh=true" : ""}`),
  modelDirs: () => get("/api/models/local/dirs"),
  // Sustituye la lista entera. `saved` solo trae las carpetas que existen.
  saveModelDirs: (dirs) => send("POST", "/api/models/local/dirs", { dirs }),
  compat: ({ engine, quant, kvCache, contextLen, moeOffload }) =>
    get(
      `/api/models/compat/all?${query({
        engine,
        quant,
        kv_cache: kvCache,
        context_len: contextLen,
        moe_offload: moeOffload,
      })}`,
    ),

  optimize: (engine, modelId, qualityFloor = false) =>
    send("POST", "/api/optimize", { engine, model_id: modelId, quality_floor: qualityFloor }),
  recommendations: ({ top = 60, qualityFloor = true } = {}) =>
    get(`/api/optimize/recommendations?${query({ top, quality_floor: qualityFloor })}`),
  quants: ({ engine, modelId, kvCache = "f16", contextLen = 4096 }) =>
    get(
      `/api/optimize/quants?${query({
        engine,
        model_id: modelId,
        kv_cache: kvCache,
        context_len: contextLen,
      })}`,
    ),
  modelEngines: (modelId) => get(`/api/optimize/model-engines?${query({ model_id: modelId })}`),
  byCompression: ({ engine = "llamacpp", contextLen = 8192 } = {}) =>
    get(`/api/optimize/by-compression?${query({ engine, context_len: contextLen })}`),

  startBenchmark: (body) => send("POST", "/api/benchmark/run", body),
  stopBenchmark: (runId) => send("POST", `/api/benchmark/${id(runId)}/stop`),
  activeBenchmarks: () => get("/api/benchmark/active"),
  startSweep: (base, quants) => send("POST", "/api/benchmark/sweep", { base, quants }),
  sweepStatus: (sweepId) => get(`/api/benchmark/sweep/${id(sweepId)}`),
  stopSweep: (sweepId) => send("POST", `/api/benchmark/sweep/${id(sweepId)}/stop`),

  history: () => get("/api/history"),
  run: (runId) => get(`/api/history/${id(runId)}`),
  compareRuns: (ids) => get(`/api/history/compare/runs?ids=${ids.map(id).join(",")}`),
  deleteRun: (runId) => send("DELETE", `/api/history/${id(runId)}`),

  qualityCandidates: () => get("/api/quality/candidates"),
  qualityResults: () => get("/api/quality/results"),
  measureQuality: (body) => send("POST", "/api/quality/measure", body),
  activeQuality: () => get("/api/quality/active"),
  cancelQuality: (job) => send("POST", `/api/quality/measure/${id(job)}/cancel`),

  serveStatus: () => get("/api/serve/status"),
  serveLoad: (body) => send("POST", "/api/serve/load", body),
  // Devuelve una forma reducida: tras llamarlo se vuelve a pedir serveStatus.
  serveUnload: () => send("POST", "/api/serve/unload"),
  serveChat: (body, signal) =>
    request("/api/serve/chat", { method: "POST", body: JSON.stringify(body), signal }),
  serveGenerate: (body, signal) =>
    request("/api/serve/generate", { method: "POST", body: JSON.stringify(body), signal }),

  keys: () => get("/api/keys"),
  saveKey: (provider, key) => send("POST", "/api/keys", { provider, key }),
  deleteKey: (provider) => send("DELETE", `/api/keys/${id(provider)}`),
};
