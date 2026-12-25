// Lecturas del backend. Las páginas usan estos hooks, no `api` directamente: así dos
// pantallas que piden lo mismo comparten caché y una acción invalida una sola clave.
import { QueryClient, useQuery } from "@tanstack/react-query";
import { api } from "../api/client.js";
import { useModules } from "./modules.jsx";

export const queryClient = new QueryClient({
  defaultOptions: {
    // «always»: el backend es local. Sin internet, por defecto las peticiones se quedarían en pausa.
    queries: { networkMode: "always", retry: 1, staleTime: 10_000 },
    mutations: { networkMode: "always" },
  },
});

export const keys = {
  hardware: ["hardware"],
  modules: ["modules"],
  engines: ["engines"],
  engineLogs: (id) => ["engines", id, "logs"],
  models: ["models"],
  hubSearch: (params) => ["hub", "search", params],
  hubModel: (id) => ["hub", "model", id],
  localModels: ["local-models"],
  modelDirs: ["model-dirs"],
  compat: (params) => ["compat", params],
  optimize: (engine, modelId, floor) => ["optimize", engine, modelId, floor],
  recommendations: ["recommendations"],
  quants: (params) => ["quants", params],
  modelEngines: (modelId) => ["model-engines", modelId],
  byCompression: (params) => ["by-compression", params],
  history: ["history"],
  run: (id) => ["history", id],
  compare: (ids) => ["history", "compare", ids],
  qualityCandidates: ["quality", "candidates"],
  qualityResults: ["quality", "results"],
  serve: ["serve"],
  apiKeys: ["keys"],
};

const HOUR = 3_600_000;

export const useHardware = () =>
  useQuery({ queryKey: keys.hardware, queryFn: api.hardware, staleTime: 30_000 });

// `poll`: solo donde se ve el estado de los motores cambiar.
export const useEngines = ({ poll = false } = {}) =>
  useQuery({
    queryKey: keys.engines,
    queryFn: api.engines,
    refetchInterval: poll ? 4000 : false,
  });

export const useEngineLogs = (engineId, { enabled = true } = {}) =>
  useQuery({
    queryKey: keys.engineLogs(engineId),
    queryFn: () => api.engineLogs(engineId),
    enabled,
    refetchInterval: 3000,
  });

export const useModels = () =>
  useQuery({ queryKey: keys.models, queryFn: api.models, staleTime: HOUR });

export function useModel(modelId) {
  const query = useModels();
  return { ...query, data: query.data?.find((m) => m.id === modelId) };
}

export const useLocalModels = () =>
  useQuery({ queryKey: keys.localModels, queryFn: () => api.localModels(), staleTime: 60_000 });

export const useModelDirs = () => useQuery({ queryKey: keys.modelDirs, queryFn: api.modelDirs });

// params: { engine, quant, kvCache, contextLen, moeOffload }
export const useCompat = (params, { enabled = true } = {}) =>
  useQuery({
    queryKey: keys.compat(params),
    queryFn: () => api.compat(params),
    enabled,
    staleTime: 60_000,
    placeholderData: (previous) => previous, // al cambiar un ajuste la lista no parpadea
  });

// qualityFloor: sin bajar de la calidad recomendada.
export const useOptimize = (engine, modelId, { qualityFloor = false, enabled = true } = {}) =>
  useQuery({
    queryKey: keys.optimize(engine, modelId, qualityFloor),
    queryFn: () => api.optimize(engine, modelId, qualityFloor),
    enabled: enabled && !!engine && !!modelId,
    staleTime: 60_000,
  });

// Sin los de imagen: el backend los puntúa como si fueran de texto.
export const useRecommendations = () =>
  useQuery({
    queryKey: keys.recommendations,
    queryFn: () => api.recommendations(),
    staleTime: 60_000,
    select: (rows) => rows.filter((r) => r.model.modality !== "image"),
  });

// params: { engine, modelId, kvCache, contextLen }
export const useQuants = (params) =>
  useQuery({
    queryKey: keys.quants(params),
    queryFn: () => api.quants(params),
    enabled: !!params.engine && !!params.modelId,
    staleTime: 60_000,
  });

export const useModelEngines = (modelId) =>
  useQuery({
    queryKey: keys.modelEngines(modelId),
    queryFn: () => api.modelEngines(modelId),
    enabled: !!modelId,
    staleTime: 60_000,
  });

export const useByCompression = (params) =>
  useQuery({
    queryKey: keys.byCompression(params),
    queryFn: () => api.byCompression(params),
    staleTime: 60_000,
    placeholderData: (previous) => previous,
  });

const anyRunning = (rows) => rows?.some((r) => r.status === "running");

// Con el módulo apagado el backend contesta 503: no se pregunta.
export function useHistory() {
  const { isEnabled } = useModules();
  return useQuery({
    queryKey: keys.history,
    queryFn: api.history,
    enabled: isEnabled("history"),
    refetchInterval: (query) => (anyRunning(query.state.data) ? 3000 : false),
  });
}

export function useRun(runId) {
  const { isEnabled } = useModules();
  return useQuery({
    queryKey: keys.run(runId),
    queryFn: () => api.run(runId),
    enabled: !!runId && isEnabled("history"),
    refetchInterval: (query) => (query.state.data?.run.status === "running" ? 3000 : false),
  });
}

export const useCompareRuns = (ids) =>
  useQuery({
    queryKey: keys.compare(ids),
    queryFn: () => api.compareRuns(ids),
    enabled: ids.length > 0,
  });

export function useQualityCandidates() {
  const { isEnabled } = useModules();
  return useQuery({
    queryKey: keys.qualityCandidates,
    queryFn: api.qualityCandidates,
    enabled: isEnabled("quality"),
  });
}

export function useQualityResults() {
  const { isEnabled } = useModules();
  return useQuery({
    queryKey: keys.qualityResults,
    queryFn: api.qualityResults,
    enabled: isEnabled("quality"),
  });
}

// { openai: bool, … }: solo si hay clave guardada, nunca su valor.
export function useApiKeys() {
  const { isEnabled } = useModules();
  return useQuery({
    queryKey: keys.apiKeys,
    queryFn: api.keys,
    enabled: isEnabled("cloud_keys"),
  });
}
