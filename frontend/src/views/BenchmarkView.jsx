import { useEffect, useRef, useState } from "react";
import { Play, Square, Image as ImageIcon } from "lucide-react";
import { api, humanizeError, translateDetail } from "../api";
import { PageHeader, Card, Field, Select, Input, Button, Badge, Spinner, Stat } from "../components/ui.jsx";
import { useToast } from "../components/toast.jsx";
import { useT } from "../i18n/index.jsx";
import { useModules } from "../modules.jsx";
import {
  COMPRESSION_KV,
  CTX_MAX,
  CTX_MIN,
  buildRunBody,
  buildSweepBase,
  formFromBody,
  isContextValid,
} from "../lib/benchmarkConfig.js";

// Ejemplos del identificador de modelo de cada proveedor; solo se usan como placeholder.
const API_MODEL_EXAMPLE = {
  openai: "gpt-4o-mini",
  anthropic: "claude-haiku-4-5",
  openrouter: "meta-llama/llama-3.1-8b-instruct",
  nvidia: "meta/llama-3.1-8b-instruct",
};

// `tier` = dificultad declarada en data/prompts.json. La batería cubre los tres tramos a
// propósito: si todos los prompts son fáciles, los modelos buenos empatan en 100 y la nota
// deja de ordenar nada. `on` marca la selección por defecto: uno de cada capacidad, con
// tramos mezclados, sin dispararle el tiempo de ejecución.
const ALL_PROMPTS = [
  { id: "chat", labelKey: "benchmark.prompts.chat", tier: "easy", on: true },
  { id: "reasoning", labelKey: "benchmark.prompts.reasoning", tier: "medium", on: true },
  { id: "code", labelKey: "benchmark.prompts.code", tier: "medium", on: true },
  { id: "summary", labelKey: "benchmark.prompts.summary", tier: "medium", on: true },
  { id: "logic", labelKey: "benchmark.prompts.logic", tier: "hard", on: true },
  { id: "instructions", labelKey: "benchmark.prompts.instructions", tier: "hard", on: true },
  { id: "long-context", labelKey: "benchmark.prompts.longContext", tier: "hard", on: true },
  { id: "json-extract", labelKey: "benchmark.prompts.jsonExtract", tier: "hard" },
  { id: "unanswerable", labelKey: "benchmark.prompts.unanswerable", tier: "hard" },
  { id: "code-hard", labelKey: "benchmark.prompts.codeHard", tier: "hard" },
  { id: "long-context-count", labelKey: "benchmark.prompts.longContextCount", tier: "hard" },
  { id: "vision-scene", labelKey: "benchmark.prompts.visionScene", tier: "medium", vision: true },
  { id: "vision-count", labelKey: "benchmark.prompts.visionCount", tier: "medium", vision: true },
];
const VISION_PROMPT_IDS = ALL_PROMPTS.filter((p) => p.vision).map((p) => p.id);

// Distintivo de dificultad. Las escalas emerald/amber/rose están remapeadas a la paleta
// Fervon en tailwind.config.js, así que no introducen colores fríos.
const TIER_CLASS = {
  easy: "bg-emerald-500/15 text-emerald-300",
  medium: "bg-amber-500/15 text-amber-300",
  hard: "bg-rose-500/15 text-rose-300",
};

// Mapea kv_cache del optimizador → preset de compresión del frontend
const KV_TO_COMPRESSION = { f16: "quality", q8_0: "balanced", q5_0: "compressed", q4_0: "aggressive" };

// Claves i18n para el status de compatibilidad de cada cuantización
const STATUS_LABEL = {
  ok: "benchmark.quantStatus.ok",
  moe: "benchmark.quantStatus.moe",
  partial: "benchmark.quantStatus.partial",
  cpu: "benchmark.quantStatus.cpu",
  disk: "benchmark.quantStatus.disk",
  fail: "benchmark.quantStatus.fail",
  nofile: "benchmark.quantStatus.nofile",
};
const statusLabelKey = (s) => STATUS_LABEL[s] || s;

// La tabla "modelos más potentes por compresión" viene del backend, que trae el nombre del
// preset en castellano (`label`). Con la UI en inglés se colaba "Calidad/Equilibrado/…" en
// medio de la tabla, así que se traduce por el id del preset y solo se cae al texto del
// backend si algún día llega un preset que la UI no conoce.
function presetLabel(t, row) {
  const key = `benchmark.compression.${row.preset}.label`;
  const hit = t(key);
  return hit === key ? row.label : hit;
}
const isQuantDisabled = (s) => s === "disk" || s === "fail" || s === "nofile";

// Presets de compresión. Los campos de texto guardan CLAVES i18n; el llamador hace t(...).
const COMPRESSION_PRESETS = [
  {
    id: "quality", labelKey: "benchmark.compression.quality.label", factor: 1.0,
    descKey: "benchmark.compression.quality.desc",
    whatKey: "benchmark.compression.quality.what",
    affectsKey: "benchmark.compression.quality.affects",
    allowsKey: "benchmark.compression.quality.allows",
  },
  {
    id: "balanced", labelKey: "benchmark.compression.balanced.label", factor: 0.5,
    descKey: "benchmark.compression.balanced.desc",
    whatKey: "benchmark.compression.balanced.what",
    affectsKey: "benchmark.compression.balanced.affects",
    allowsKey: "benchmark.compression.balanced.allows",
  },
  {
    id: "compressed", labelKey: "benchmark.compression.compressed.label", factor: 0.38,
    descKey: "benchmark.compression.compressed.desc",
    whatKey: "benchmark.compression.compressed.what",
    affectsKey: "benchmark.compression.compressed.affects",
    allowsKey: "benchmark.compression.compressed.allows",
  },
  {
    id: "aggressive", labelKey: "benchmark.compression.aggressive.label", factor: 0.25,
    descKey: "benchmark.compression.aggressive.desc",
    whatKey: "benchmark.compression.aggressive.what",
    affectsKey: "benchmark.compression.aggressive.affects",
    allowsKey: "benchmark.compression.aggressive.allows",
  },
  {
    id: "extreme", labelKey: "benchmark.compression.extreme.label", factor: 0.25,
    descKey: "benchmark.compression.extreme.desc",
    whatKey: "benchmark.compression.extreme.what",
    affectsKey: "benchmark.compression.extreme.affects",
    allowsKey: "benchmark.compression.extreme.allows",
  },
].map((p) => ({ ...p, ...COMPRESSION_KV[p.id] }));

export default function BenchmarkView({ dockerDown, navPayload, benchmark }) {
  const [engines, setEngines] = useState([]);
  const [models, setModels] = useState([]);
  const [engine, setEngine] = useState("llamacpp");
  const [model, setModel] = useState("");
  const [quant, setQuant] = useState("Q4_K_M");
  const [sweepQuants, setSweepQuants] = useState([]);
  const [localModel, setLocalModel] = useState(null);
  const [compression, setCompression] = useState("balanced");
  const [feasibleQuants, setFeasibleQuants] = useState({}); // { Q4_K_M: 'ok', IQ1_S: 'disk', ... }
  const [loadingQuants, setLoadingQuants] = useState(false);
  const [engineRecs, setEngineRecs] = useState([]); // lista de EngineRec para el modelo actual
  const [loadingRecs, setLoadingRecs] = useState(false);
  const [customCtx, setCustomCtx] = useState(""); // override de contexto

  // Estado del benchmark vive en App (vía useBenchmarkRun) para sobrevivir
  // al desmontaje de esta vista al cambiar de pestaña.
  // `busy` = hay un run o un barrido lanzándose o en marcha: el formulario enseña SU
  // configuración y queda bloqueado.
  const { running, starting, sweep, busy, events, results, progress, failures } = benchmark;
  const toast = useToast();
  const t = useT();
  const { isEnabled } = useModules();
  // Los ajustes automáticos de más abajo (cuantización viable, configuración óptima) llegan
  // tarde y por red: no deben pisar la configuración de lo que ya está en marcha.
  const busyRef = useRef(busy);
  busyRef.current = busy;

  // Aplicar config de navegación (desde Dashboard u otras vistas)
  useEffect(() => {
    if (navPayload?.config) {
      // Viene con la config completa del optimizador
      const cfg = navPayload.config;
      setLocalModel(null);
      setModel(cfg.model_id);
      setEngine(cfg.engine || "llamacpp");
      if (cfg.quant) setQuant(cfg.quant);
      // kv_cache q4_0 + nkvo=true → "extreme"; q4_0 sin nkvo → "aggressive"
      const compression =
        cfg.kv_cache === "q4_0" && cfg.flags?.nkvo
          ? "extreme"
          : KV_TO_COMPRESSION[cfg.kv_cache] || "balanced";
      setCompression(compression);
      // No tocamos customCtx — debe seguir como override manual del usuario ("auto" por defecto)
    } else if (navPayload?.localModel) {
      const m = navPayload.localModel;
      setLocalModel(m);
      if (m.quant) setQuant(m.quant);
      setEngine("llamacpp");
    } else if (navPayload?.model) {
      setLocalModel(null);
      setModel(navPayload.model);
      setEngine("llamacpp");
    }
  }, [navPayload]);

  // Re-optimizar automáticamente cuando cambia modelo o motor: evita combinaciones
  // imposibles (ej. TinyLlama 1.1B con quant IQ1_M heredado de un modelo grande, que
  // bartowski no publica en HF y produce 401). Sólo actualiza quant y compresión —
  // el contexto (customCtx) sigue siendo override manual del usuario.
  useEffect(() => {
    if (!model || localModel || busyRef.current) return;
    let cancelled = false;
    api
      .optimize(engine, model)
      .then((res) => {
        if (cancelled || busyRef.current || !res?.config?.feasible) return;
        const cfg = res.config;
        if (cfg.quant) setQuant(cfg.quant);
        const comp =
          cfg.kv_cache === "q4_0" && cfg.flags?.nkvo
            ? "extreme"
            : KV_TO_COMPRESSION[cfg.kv_cache] || "balanced";
        setCompression(comp);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [model, engine, localModel]);
  const [prompts, setPrompts] = useState(ALL_PROMPTS.filter((p) => p.on).map((p) => p.id));
  const [keepAlive, setKeepAlive] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [savedKeys, setSavedKeys] = useState({}); // proveedor → ¿hay clave en el llavero?
  const [apiModels, setApiModels] = useState({}); // proveedor → modelo escrito a mano
  const [judgeMode, setJudgeMode] = useState("heuristic"); // heuristic | self | api
  const [judgeApi, setJudgeApi] = useState({ engine: "openai", model: "gpt-4o-mini", base_url: "", api_key: "" });
  // Speculative decoding (DFLASH) — solo vLLM/SGLang
  const [dflash, setDflash] = useState(false);
  const [dflashDraft, setDflashDraft] = useState("");
  const [dflashTokens, setDflashTokens] = useState(16);

  const keysOn = isEnabled("cloud_keys");
  useEffect(() => {
    if (keysOn) api.listKeys().then(setSavedKeys).catch(() => {});
    else setSavedKeys({});
  }, [keysOn]);

  useEffect(() => {
    const failed = (e) => toast.error(humanizeError(e, t, t("benchmark.toast.loadFailed")));
    api.listEngines().then(setEngines).catch(failed);
    api
      .listModels()
      .then((m) => {
        setModels(m);
        // Funcional para leer el valor actual de model, no el del closure (que es "" al
        // montar). Sin esto, si navPayload ya seteó el modelo, lo pisamos con m[0].
        if (m[0]) setModel((prev) => prev || m[0].id);
      })
      .catch(failed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Con algo en marcha, el formulario enseña su configuración: al volver a la vista o al
  // recargar se montaba con los valores por defecto. Lo lanzado desde aquí ya está puesto.
  const appliedRef = useRef(null);
  useEffect(() => {
    const cfg = benchmark.config;
    if (!busy || !cfg || !engines.length || appliedRef.current === cfg) return;
    appliedRef.current = cfg;
    const isApi = engines.find((e) => e.meta.id === cfg.engine)?.meta.type === "api";
    const f = formFromBody(cfg, { isApi });
    setEngine(f.engine);
    if (isApi) setApiModels((m) => ({ ...m, [f.engine]: f.apiModel }));
    if (f.model) setModel(f.model);
    if (f.localModel !== undefined) setLocalModel(f.localModel);
    if (f.quant) setQuant(f.quant);
    if (f.prompts) setPrompts(f.prompts);
    if (f.compression) setCompression(f.compression);
    if (f.customCtx != null) setCustomCtx(f.customCtx);
    if (f.keepAlive != null) setKeepAlive(f.keepAlive);
    if (f.judgeMode) setJudgeMode(f.judgeMode);
    if (f.dflash != null) setDflash(f.dflash);
    if (f.dflashDraft) setDflashDraft(f.dflashDraft);
    if (f.dflashTokens) setDflashTokens(f.dflashTokens);
    setSweepQuants(cfg.sweepQuants || []);
    if (f.localModel) {
      // El cuerpo solo trae la ruta; arquitectura, tamaño y visión están en el escaneo.
      api
        .listLocalModels()
        .then((list) => {
          const full = list.find((m) => m.path === f.localModel.path);
          if (full) setLocalModel((cur) => (cur?.path === full.path ? full : cur));
        })
        .catch(() => {});
    }
  }, [busy, benchmark.config, engines]);

  // Cargar status real de cada cuantización cuando cambia modelo o motor
  useEffect(() => {
    const selEng = engines.find((e) => e.meta.id === engine);
    const isApi = selEng?.meta.type === "api";
    if (!model || localModel || isApi || !engines.length) {
      setFeasibleQuants({});
      return;
    }
    let cancelled = false;
    setLoadingQuants(true);
    api
      .getQuants(engine, model)
      .then((rows) => {
        if (cancelled) return;
        const map = {};
        for (const row of rows) map[row.quant] = row.status;
        setFeasibleQuants(map);
        if (busyRef.current) return;
        // Si la quant actual es inviable, auto-cambiar a la mejor disponible
        setQuant((prev) => {
          if (isQuantDisabled(map[prev])) {
            const best = rows.find((r) => !isQuantDisabled(r.status));
            return best ? best.quant : prev;
          }
          return prev;
        });
        // Sacar del sweep las quants inviables
        setSweepQuants((prev) => prev.filter((q) => !isQuantDisabled(map[q])));
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoadingQuants(false); });
    return () => { cancelled = true; };
  }, [model, engine, localModel, engines]);

  // Cargar recomendaciones de motor para el modelo seleccionado
  useEffect(() => {
    if (!model || localModel) {
      setEngineRecs([]);
      return;
    }
    let cancelled = false;
    setLoadingRecs(true);
    api
      .getModelEngines(model)
      .then((recs) => { if (!cancelled) setEngineRecs(recs); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoadingRecs(false); });
    return () => { cancelled = true; };
  }, [model, localModel]);

  const selectedEngine = engines.find((e) => e.meta.id === engine);
  const engineIsApi = selectedEngine?.meta.type === "api";
  const selectedModel = models.find((m) => m.id === model);
  const modelHasGguf = !!selectedModel?.hf_gguf;
  // Un GGUF de disco NO está en el catálogo, así que jamás lleva el tag `vision`: si solo
  // miramos `selectedModel`, un Qwen2-VL local deja los prompts de imagen deshabilitados
  // para siempre y no hay forma de lanzarlo. La señal para los locales es el mmproj hermano
  // que publica `/api/models/local` — el mismo que el backend carga con `--mmproj`.
  const isVisionModel = localModel
    ? !!localModel.mmproj
    : !!selectedModel?.tags?.includes("vision");
  // Cuantizaciones válidas para el motor elegido (GGUF en llama.cpp, awq/gptq/fp8 en los
  // Docker, vacío en ollama/API). Las publica el backend en la metadata del motor.
  const engineQuants = selectedEngine?.meta?.quants ?? [];
  // DFLASH (speculative decoding) solo aplica a vLLM/SGLang
  const supportsSpec = engine === "vllm" || engine === "sglang";
  const apiModel = apiModels[engine] || "";
  const apiReady = !!apiModel.trim() && (!!apiKey || !!savedKeys[engine]);
  // Determinar si el motor está listo para arrancar
  const engineNativeReady = selectedEngine?.runtimes?.some(
    (r) => r.runtime === "native" && r.ready
  );
  const engineDockerReady = selectedEngine?.runtimes?.some(
    (r) => r.runtime === "docker" && r.ready
  );
  const canRun = engineIsApi
    ? apiReady
    : engine === "llamacpp"
    ? !!localModel || modelHasGguf
    : engine === "ollama"
    ? engineNativeReady && !!selectedModel?.ollama_tag
    : ["vllm", "sglang", "tgi"].includes(engine)
    ? engineDockerReady && !!selectedModel?.hf_repo
    : selectedEngine?.status?.state === "running";

  const ctxValid = isContextValid(customCtx);
  const ctxShown = !engineIsApi && !supportsSpec;
  const launchable = canRun && prompts.length > 0 && (!ctxShown || ctxValid);
  const showQuant = results.some((r) => r.quant);

  const form = {
    engine,
    isApi: engineIsApi,
    model,
    apiModel,
    localModel,
    quant,
    prompts,
    keepAlive,
    apiKey,
    compression,
    customCtx: ctxShown ? customCtx : "",
    dflash: supportsSpec && dflash,
    dflashDraft,
    dflashTokens,
    judgeMode,
    judgeApi,
  };

  const launch = async (fn, body, errorKey) => {
    appliedRef.current = body; // el formulario ya enseña esta configuración
    try {
      await fn(body);
    } catch (e) {
      toast.error(humanizeError(e, t, t(errorKey)));
    }
  };

  const start = () => {
    const notes = engineIsApi
      ? ""
      : localModel
      ? t("benchmark.notes.local", { filename: localModel.filename, compression })
      : t("benchmark.notes.compression", { compression });
    launch(benchmark.start, buildRunBody(form, notes), "benchmark.toast.launchFailed");
  };

  const startSweep = () => {
    const notes = t("benchmark.notes.sweep", { quants: sweepQuants.join("+") });
    launch(
      benchmark.startSweep,
      { ...buildSweepBase(form, notes), sweepQuants },
      "benchmark.toast.sweepFailed"
    );
  };

  const stop = () =>
    benchmark
      .stop()
      .catch((e) => toast.error(humanizeError(e, t, t("benchmark.toast.stopFailed"))));

  const cancelSweep = () =>
    benchmark
      .stopSweep()
      .catch((e) => toast.error(humanizeError(e, t, t("benchmark.toast.sweepCancelFailed"))));

  const toggleSweepQuant = (q) =>
    setSweepQuants((s) => (s.includes(q) ? s.filter((x) => x !== q) : [...s, q]));

  const togglePrompt = (id) =>
    setPrompts((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  // El prompt de visión solo aplica a modelos multimodales: deselecciónalo al cambiar
  // a un modelo sin visión para no enviarlo (el backend igual lo gatea, esto evita ruido).
  useEffect(() => {
    // Mantén los prompts de visión solo si el modelo es de visión o el motor es una API
    // multimodal; si no, deselecciónalos.
    if (!isVisionModel && !engineIsApi && !busyRef.current) {
      setPrompts((p) => p.filter((id) => !VISION_PROMPT_IDS.includes(id)));
    }
  }, [isVisionModel, engineIsApi]);

  // Al cambiar de motor, si el quant actual no es válido para él, salta al primero válido
  // y limpia del sweep los quants que ese motor no admite.
  useEffect(() => {
    if (!engineQuants.length || busyRef.current) return;
    if (!engineQuants.includes(quant)) setQuant(engineQuants[0]);
    setSweepQuants((s) => s.filter((q) => engineQuants.includes(q)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, engineQuants.join("|")]);

  return (
    <>
      <PageHeader
        title={t("benchmark.header.title")}
        subtitle={t("benchmark.header.subtitle")}
      />
      <div className="grid gap-6 p-8 lg:grid-cols-2">
        <Card title={t("benchmark.config.title")}>
          <div className="grid gap-4">
            <Field label={t("benchmark.fields.engine")}>
              <Select
                value={engine}
                onChange={(e) => setEngine(e.target.value)}
                disabled={busy}
              >
                {engines.map((e) => {
                  const isApi = e.meta.type === "api";
                  const runtimeReady = isApi || e.runtimes?.some((r) => r.ready);
                  return (
                    <option key={e.meta.id} value={e.meta.id} disabled={!runtimeReady}>
                      {e.meta.name} ({e.meta.type}){!runtimeReady ? ` · ${t("benchmark.options.notInstalled")}` : ""}
                    </option>
                  );
                })}
              </Select>
            </Field>
            {engineRecs.length > 0 && !localModel && !engineIsApi && (
              <EngineMatrix
                recs={engineRecs}
                loading={loadingRecs}
                selectedEngine={engine}
                onSelect={(id) => !busy && setEngine(id)}
              />
            )}
            {engineIsApi ? (
              <Field label={t("benchmark.fields.model")} hint={t("benchmark.apiModel.hint")}>
                <Input
                  value={apiModel}
                  onChange={(e) => setApiModels((m) => ({ ...m, [engine]: e.target.value }))}
                  disabled={busy}
                  spellCheck={false}
                  placeholder={t("benchmark.apiModel.placeholder", {
                    example: API_MODEL_EXAMPLE[engine] || "…",
                  })}
                />
              </Field>
            ) : localModel ? (
              <Field label={t("benchmark.fields.localGguf")}>
                <div className="rounded border border-emerald-700/40 bg-emerald-950/20 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-emerald-200">
                        {localModel.name || localModel.filename}
                      </div>
                      <div className="mt-0.5 truncate text-xs text-slate-400" title={localModel.path}>
                        {localModel.path}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1 text-[11px]">
                        {localModel.architecture && <Badge tone="indigo">{localModel.architecture}</Badge>}
                        {localModel.quant && <Badge>{localModel.quant}</Badge>}
                        {localModel.size_gb != null && (
                          <Badge tone="slate">{localModel.size_gb} GB</Badge>
                        )}
                        {localModel.params_b && <Badge tone="slate">{localModel.params_b}B</Badge>}
                        {localModel.is_moe && <Badge tone="purple">MoE</Badge>}
                      </div>
                    </div>
                    <button
                      onClick={() => setLocalModel(null)}
                      className="text-xs text-slate-500 hover:text-rose-300"
                      disabled={busy}
                    >
                      {t("benchmark.localGguf.change")}
                    </button>
                  </div>
                </div>
              </Field>
            ) : (
              <Field label={t("benchmark.fields.model")}>
                <Select
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  disabled={busy}
                >
                  {models.map((m) => {
                    const compatible = engine === "llamacpp"
                      ? !!m.hf_gguf
                      : engine === "ollama"
                      ? !!m.ollama_tag
                      : ["vllm", "sglang", "tgi"].includes(engine)
                      ? !!m.hf_repo
                      : true;
                    return (
                      <option key={m.id} value={m.id} disabled={!compatible}>
                        {m.name}{!compatible ? ` · ${t("benchmark.options.incompatible")}` : ""}
                      </option>
                    );
                  })}
                </Select>
                {selectedModel && !modelHasGguf && engine === "llamacpp" && (
                  <p className="mt-1 text-xs text-amber-300">
                    {t("benchmark.model.noGguf")}
                  </p>
                )}
              </Field>
            )}
            {!engineIsApi && !localModel && engineQuants.length > 0 && (
              <>
                <Field
                  label={t("benchmark.fields.quant")}
                  hint={loadingQuants ? t("benchmark.quant.checking") : t("benchmark.quant.singleRun")}
                >
                  <Select value={quant} onChange={(e) => setQuant(e.target.value)} disabled={busy}>
                    {engineQuants.map((q) => {
                      const st = feasibleQuants[q];
                      const disabled = isQuantDisabled(st);
                      return (
                        <option key={q} value={q} disabled={disabled}>
                          {q}{st ? ` · ${t(statusLabelKey(st))}` : ""}
                        </option>
                      );
                    })}
                  </Select>
                </Field>
                <Field label={t("benchmark.fields.sweep")} hint={t("benchmark.sweep.hint")}>
                  <div className="flex flex-wrap gap-2">
                    {engineQuants.map((q) => {
                      const st = feasibleQuants[q];
                      const infeasible = isQuantDisabled(st);
                      const selected = sweepQuants.includes(q);
                      return (
                        <button
                          key={q}
                          type="button"
                          onClick={() => !infeasible && toggleSweepQuant(q)}
                          disabled={busy || infeasible}
                          title={st ? t(statusLabelKey(st)) : undefined}
                          aria-pressed={selected}
                          className={`rounded-md border px-2 py-1 text-xs transition-opacity ${
                            infeasible
                              ? "cursor-not-allowed border-slate-800 text-slate-600 opacity-40"
                              : selected
                              ? "border-purple-500 bg-purple-500/10 text-purple-200"
                              : st === "cpu"
                              ? "border-amber-800/60 text-amber-600 hover:text-amber-400"
                              : st === "partial"
                              ? "border-yellow-700/60 text-yellow-600 hover:text-yellow-400"
                              : "border-slate-700 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {q}
                        </button>
                      );
                    })}
                  </div>
                </Field>
              </>
            )}
            {!engineIsApi && !supportsSpec && (
              <CompressionField
                value={compression}
                onChange={setCompression}
                running={busy}
                model={selectedModel}
                localModel={localModel}
                customCtx={customCtx}
                onCustomCtx={setCustomCtx}
              />
            )}
            {supportsSpec && (
              <Field
                label={t("benchmark.dflash.label")}
                hint={t("benchmark.dflash.hint")}
              >
                <label className="mb-2 flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={dflash}
                    onChange={(e) => setDflash(e.target.checked)}
                    disabled={busy}
                    className="accent-indigo-500"
                  />
                  {t("benchmark.dflash.enable")}
                </label>
                {dflash && (
                  <div className="space-y-2">
                    <Input
                      placeholder={t("benchmark.dflash.draftPlaceholder")}
                      value={dflashDraft}
                      onChange={(e) => setDflashDraft(e.target.value)}
                      disabled={busy}
                    />
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <span>{t("benchmark.dflash.specTokens")}</span>
                      <Input
                        type="number"
                        min="1"
                        value={dflashTokens}
                        onChange={(e) => setDflashTokens(e.target.value)}
                        disabled={busy}
                        className="w-20"
                      />
                    </div>
                    <p className="text-[11px] text-slate-500">
                      {t("benchmark.dflash.note")}
                    </p>
                  </div>
                )}
              </Field>
            )}
            {engineIsApi && (
              <Field
                label={t("benchmark.fields.apiKey")}
                hint={t(savedKeys[engine] ? "benchmark.apiKey.saved" : "benchmark.apiKey.missing")}
              >
                <Input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  disabled={busy}
                  placeholder="••••••••"
                />
              </Field>
            )}
            <Field
              label={t("benchmark.fields.prompts")}
              hint={
                isVisionModel
                  ? t("benchmark.prompts.visionHint")
                  : engineIsApi
                  ? t("benchmark.prompts.apiHint")
                  : undefined
              }
            >
              <div className="flex flex-wrap gap-2">
                {ALL_PROMPTS.map((p) => {
                  const blocked = p.vision && !isVisionModel && !engineIsApi;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => togglePrompt(p.id)}
                      disabled={busy || blocked}
                      title={blocked ? t("benchmark.prompts.blocked") : undefined}
                      aria-pressed={prompts.includes(p.id)}
                      className={`inline-flex items-center gap-1 rounded-md border px-3 py-1 text-xs transition disabled:cursor-not-allowed disabled:opacity-40 ${
                        prompts.includes(p.id)
                          ? "border-indigo-500 bg-indigo-500/10 text-indigo-200"
                          : "border-slate-700 text-slate-400"
                      }`}
                    >
                      {p.vision && <ImageIcon size={11} />}
                      {t(p.labelKey)}
                      <span
                        className={`ml-1 rounded px-1 text-[10px] uppercase ${TIER_CLASS[p.tier]}`}
                        title={t(`benchmark.prompts.tier.${p.tier}`)}
                      >
                        {t(`benchmark.prompts.tierShort.${p.tier}`)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </Field>
            <JudgeField
              mode={judgeMode}
              onMode={setJudgeMode}
              judge={judgeApi}
              onJudge={setJudgeApi}
              running={busy}
            />
            {!engineIsApi && (
              <label className="flex items-center gap-2 text-xs text-slate-400">
                <input
                  type="checkbox"
                  checked={keepAlive}
                  onChange={(e) => setKeepAlive(e.target.checked)}
                  disabled={busy}
                />
                {t("benchmark.keepAlive")}
              </label>
            )}
            <div className="flex flex-wrap gap-2 pt-2">
              {(!busy || starting) && (
                <>
                  <Button onClick={start} disabled={starting || !launchable}>
                    {starting ? <Spinner /> : <Play size={14} />} {t("benchmark.actions.launch")}
                  </Button>
                  {sweepQuants.length > 0 && !engineIsApi && !localModel && (
                    <Button
                      onClick={startSweep}
                      variant="success"
                      disabled={starting || !launchable}
                    >
                      <Play size={14} /> {t("benchmark.actions.sweep", { count: sweepQuants.length })}
                    </Button>
                  )}
                </>
              )}
              {running && !sweep && (
                <Button variant="danger" onClick={stop}>
                  <Square size={14} /> {t("benchmark.actions.stop")}
                </Button>
              )}
              {sweep && (
                <>
                  <Button variant="danger" onClick={cancelSweep} disabled={sweep.cancelled}>
                    {sweep.cancelled ? <Spinner /> : <Square size={14} />}{" "}
                    {t(sweep.cancelled ? "benchmark.actions.cancelling" : "benchmark.actions.cancelSweep")}
                  </Button>
                  <span className="self-center text-xs text-slate-400">
                    {t("benchmark.sweep.progress", {
                      done: sweep.runs.length,
                      total: sweep.queue.length,
                      quant: sweep.runs.at(-1)?.quant || "…",
                    })}
                  </span>
                </>
              )}
              {running && (
                <span className="self-center text-xs text-slate-500">{t("benchmark.runLabel", { id: running })}</span>
              )}
            </div>
            {!engineIsApi && !busy && (
              <EngineHint engine={engine} selectedEngine={selectedEngine} selectedModel={selectedModel} />
            )}
          </div>
        </Card>

        <RunningPanel events={events} progress={progress} running={busy} failures={failures} />

        {results.length > 0 && (
          <Card title={t("benchmark.results.title")} className="lg:col-span-2">
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wider text-slate-500">
                  <tr className="border-b border-slate-800">
                    {showQuant && <th className="py-2 pr-3">{t("benchmark.fields.quant")}</th>}
                    <th className="py-2 pr-3">{t("benchmark.results.colPrompt")}</th>
                    <th className="py-2 pr-3">{t("benchmark.results.colTtft")}</th>
                    <th className="py-2 pr-3">{t("benchmark.results.colDecode")}</th>
                    <th className="py-2 pr-3">{t("benchmark.results.colPrefill")}</th>
                    <th className="py-2 pr-3">{t("benchmark.results.colVramPeak")}</th>
                    <th className="py-2 pr-3">{t("benchmark.results.colRamPeak")}</th>
                    <th className="py-2 pr-3">{t("benchmark.results.colQuality")}</th>
                    <th className="py-2 pr-3">{t("benchmark.results.colTokens")}</th>
                    <th className="py-2 pr-3">{t("benchmark.results.colStatus")}</th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((r) => (
                    <tr key={`${r.run_id}:${r.prompt_id}`} className="border-b border-slate-900">
                      {showQuant && (
                        <td className="py-2 pr-3">
                          {r.quant ? <Badge tone="indigo">{r.quant}</Badge> : "—"}
                        </td>
                      )}
                      <td className="py-2 pr-3 font-medium">{r.prompt_id}</td>
                      <td className="py-2 pr-3 tabular-nums">
                        {r.error ? "—" : `${r.ttft_ms} ms`}
                        {r.ttft_std ? <span className="text-slate-500"> ±{r.ttft_std}</span> : null}
                        {r.n_samples > 1 ? (
                          <span className="ml-1 text-[10px] text-slate-600">n={r.n_samples}</span>
                        ) : null}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">
                        {r.error ? "—" : r.tps}
                        {r.tps_std ? <span className="text-slate-500"> ±{r.tps_std}</span> : null}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{r.prefill_tps || "—"}</td>
                      <td className="py-2 pr-3 tabular-nums">{r.error ? "—" : `${r.vram_gb} GB`}</td>
                      <td className="py-2 pr-3 tabular-nums">{r.error ? "—" : `${r.ram_gb} GB`}</td>
                      <td className="py-2 pr-3 tabular-nums">{r.error ? "—" : r.quality ?? "—"}</td>
                      <td className="py-2 pr-3 tabular-nums">{r.ctx_used}</td>
                      <td className="py-2 pr-3">
                        {r.error ? (
                          <Badge tone="rose" title={r.error}>
                            {t("benchmark.results.statusError")}
                          </Badge>
                        ) : (
                          <Badge tone="emerald">{t("benchmark.results.statusOk")}</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        {!engineIsApi && (
          <PowerByCompression
            engine={engine}
            contextLen={Number(customCtx) || 8192}
            selected={compression}
          />
        )}
      </div>
    </>
  );
}

function PowerByCompression({ engine, contextLen, selected }) {
  const t = useT();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    // Variable renombrada (no "t") para no sombrear el t() de i18n del componente —
    // confundía la lectura y era frágil ante futuros cambios dentro del efecto.
    const debounceId = setTimeout(() => {
      api
        .getByCompression(engine, contextLen)
        .then((r) => !cancelled && setRows(r))
        .catch(() => !cancelled && setRows([]))
        .finally(() => !cancelled && setLoading(false));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(debounceId);
    };
  }, [engine, contextLen]);

  return (
    <Card title={t("benchmark.power.title")} className="lg:col-span-2">
      <p className="mb-3 text-xs text-slate-400">
        {t("benchmark.power.intro.before")}{" "}
        <span className="font-mono text-slate-300">{contextLen.toLocaleString()}</span>{" "}
        {t("benchmark.power.intro.after")}
      </p>
      {loading && rows.length === 0 ? (
        <p className="text-sm text-slate-500">{t("benchmark.power.calculating")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wider text-slate-500">
              <tr className="border-b border-slate-800">
                <th className="py-2 pr-3">{t("benchmark.power.colCompression")}</th>
                <th className="py-2 pr-3">{t("benchmark.power.colKv")}</th>
                <th className="py-2 pr-3">{t("benchmark.power.colTopFullGpu")}</th>
                <th className="py-2 pr-3">{t("benchmark.power.colKvCache")}</th>
                <th className="py-2 pr-3">{t("benchmark.power.colLargestRunnable")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const ok = p.top_full_gpu;
                const run = p.top_runnable;
                return (
                  <tr
                    key={p.preset}
                    className={`border-b border-slate-900 ${
                      selected === p.preset ? "bg-indigo-950/20" : ""
                    }`}
                  >
                    <td className="py-2 pr-3 font-medium text-slate-200">
                      {presetLabel(t, p)}
                    </td>
                    <td className="py-2 pr-3">
                      <Badge tone="slate">
                        {p.kv_k}/{p.kv_v}
                        {p.kv_in_ram ? "·RAM" : ""}
                      </Badge>
                    </td>
                    <td className="py-2 pr-3">
                      {ok ? (
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-emerald-200">{ok.name}</span>
                          <Badge tone="indigo">{ok.quant}</Badge>
                          <span className="text-xs text-slate-500">{ok.params_b}B</span>
                        </span>
                      ) : (
                        <span className="text-slate-600">—</span>
                      )}
                    </td>
                    <td className="py-2 pr-3 tabular-nums text-slate-400">
                      {ok ? `${ok.kv_gb} GB` : "—"}
                    </td>
                    <td className="py-2 pr-3">
                      {run ? (
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="text-slate-300">{run.name}</span>
                          <span className="text-xs text-slate-500">{run.params_b}B</span>
                          {run.status !== "ok" && <Badge tone="amber">{run.status}</Badge>}
                        </span>
                      ) : (
                        <span className="text-slate-600">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// `judge`/`onJudge` (no `api`): el prop NO debe sombrear el import `api` de ../api.
// Aunque este componente no llama a la API HTTP, nombrar el prop `api` era una trampa
// de mantenimiento (un futuro `api.listEngines()` aquí llamaría al objeto equivocado).
function JudgeField({ mode, onMode, judge, onJudge, running }) {
  const t = useT();
  const MODES = [
    { id: "heuristic", labelKey: "benchmark.judge.heuristic.label", hintKey: "benchmark.judge.heuristic.hint" },
    { id: "self", labelKey: "benchmark.judge.self.label", hintKey: "benchmark.judge.self.hint" },
    { id: "api", labelKey: "benchmark.judge.api.label", hintKey: "benchmark.judge.api.hint" },
  ];
  const cur = MODES.find((m) => m.id === mode) || MODES[0];
  return (
    <Field label={t("benchmark.judge.fieldLabel")} hint={t(cur.hintKey)}>
      <Select value={mode} onChange={(e) => onMode(e.target.value)} disabled={running}>
        {MODES.map((m) => (
          <option key={m.id} value={m.id}>
            {t(m.labelKey)}
          </option>
        ))}
      </Select>
      {mode === "api" && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Input
            placeholder={t("benchmark.judge.baseUrlPlaceholder")}
            value={judge.base_url}
            onChange={(e) => onJudge({ ...judge, base_url: e.target.value })}
            disabled={running}
          />
          <Input
            placeholder={t("benchmark.judge.modelPlaceholder")}
            value={judge.model}
            onChange={(e) => onJudge({ ...judge, model: e.target.value })}
            disabled={running}
          />
          <Input
            type="password"
            placeholder={t("benchmark.judge.apiKeyPlaceholder")}
            value={judge.api_key}
            onChange={(e) => onJudge({ ...judge, api_key: e.target.value })}
            disabled={running}
            className="col-span-2"
          />
        </div>
      )}
    </Field>
  );
}

function CompressionField({ value, onChange, running, model, localModel, customCtx, onCustomCtx }) {
  const t = useT();
  const preset = COMPRESSION_PRESETS.find((p) => p.id === value);
  // Estimación de bytes/token de KV cache en función del modelo seleccionado
  // Heurística: kv_per_token_MB(f16) ≈ 0.5 * (params/7)^0.7
  const params = model?.params_b || localModel?.params_b || 0;
  const kvF16Mb = params > 0 ? 0.5 * Math.pow(params / 7, 0.7) : 0;
  const kvActualKb = kvF16Mb * (preset?.factor || 0.5) * 1024;
  const ctx = Number(customCtx) || 4096;
  const kvAtCtxMb = (kvActualKb * ctx) / 1024;

  return (
    <div className="space-y-2">
      <Field
        label={t("benchmark.compression.fieldLabel")}
        hint={preset ? t(preset.descKey) : undefined}
      >
        <div className="grid grid-cols-5 gap-1 rounded-md border border-slate-700 bg-slate-900/40 p-1">
          {COMPRESSION_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onChange(p.id)}
              disabled={running}
              title={`${t(p.labelKey)} — ${t(p.descKey)}`}
              aria-pressed={value === p.id}
              className={`rounded px-2 py-1.5 text-[11px] font-medium transition ${
                value === p.id
                  ? p.id === "quality"
                    ? "bg-emerald-500 text-white"
                    : p.id === "balanced"
                    ? "bg-indigo-500 text-white"
                    : p.id === "compressed"
                    ? "bg-cyan-500 text-white"
                    : p.id === "aggressive"
                    ? "bg-amber-500 text-white"
                    : "bg-rose-500 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {t(p.labelKey)}
            </button>
          ))}
        </div>
      </Field>

      <details className="rounded-md border border-slate-800 bg-slate-900/30 px-3 py-2">
        <summary className="cursor-pointer text-[11px] font-medium uppercase tracking-wider text-slate-400 hover:text-slate-200">
          {t("benchmark.compression.detailsSummary")}
        </summary>
        <div className="mt-3 space-y-2.5">
          {COMPRESSION_PRESETS.map((p) => (
            <div
              key={p.id}
              className={`rounded border p-2.5 text-xs ${
                value === p.id ? "border-indigo-600/50 bg-indigo-950/20" : "border-slate-800 bg-slate-900/20"
              }`}
            >
              <div className="mb-1 flex items-center gap-2">
                <span className="font-semibold text-slate-200">{t(p.labelKey)}</span>
                <Badge tone="slate">K={p.kvK} · V={p.kvV}{p.nkvo ? " · RAM" : ""}</Badge>
              </div>
              <dl className="grid grid-cols-[88px_1fr] gap-x-2 gap-y-0.5 text-slate-400">
                <dt className="text-slate-500">{t("benchmark.compression.dtWhat")}</dt><dd className="text-slate-300">{t(p.whatKey)}</dd>
                <dt className="text-slate-500">{t("benchmark.compression.dtAffects")}</dt><dd>{t(p.affectsKey)}</dd>
                <dt className="text-slate-500">{t("benchmark.compression.dtAllows")}</dt><dd className="text-emerald-300/90">{t(p.allowsKey)}</dd>
              </dl>
            </div>
          ))}
        </div>
      </details>

      <div className="grid grid-cols-2 gap-3">
        <Field
          label={t("benchmark.context.label")}
          hint={t("benchmark.context.hint")}
          error={
            !isContextValid(customCtx) &&
            t("benchmark.context.invalid", { min: CTX_MIN, max: CTX_MAX })
          }
        >
          <Input
            type="number"
            min={CTX_MIN}
            max={CTX_MAX}
            aria-invalid={!isContextValid(customCtx)}
            placeholder={t("benchmark.context.placeholder")}
            value={customCtx}
            onChange={(e) => onCustomCtx(e.target.value)}
            disabled={running}
          />
        </Field>
        <div className="flex flex-col justify-end rounded-md border border-slate-800 bg-slate-900/40 p-2 text-xs">
          <div className="text-slate-500">{t("benchmark.context.kvAt", { tokens: ctx.toLocaleString() })}</div>
          <div className="mt-0.5 font-mono text-sm text-slate-200">
            ≈ {kvAtCtxMb < 1024 ? `${kvAtCtxMb.toFixed(0)} MB` : `${(kvAtCtxMb / 1024).toFixed(2)} GB`}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-500">
            K={preset?.kvK} · V={preset?.kvV}{preset?.nkvo ? ` · ${t("benchmark.context.inRam")}` : ""}
          </div>
        </div>
      </div>
    </div>
  );
}

function EngineHint({ engine, selectedEngine, selectedModel }) {
  const t = useT();
  const nativeRt = selectedEngine?.runtimes?.find((r) => r.runtime === "native");
  const dockerRt = selectedEngine?.runtimes?.find((r) => r.runtime === "docker");

  if (engine === "llamacpp") {
    return (
      <p className="text-xs text-slate-500">
        {t("benchmark.engineHint.llamacpp.before")} <code>%APPDATA%\InferBench\</code>{t("benchmark.engineHint.llamacpp.after")}
      </p>
    );
  }
  if (engine === "ollama") {
    if (nativeRt && !nativeRt.ready) {
      return (
        <div className="rounded border border-amber-700/40 bg-amber-950/30 p-3 text-xs text-amber-100">
          <p className="font-semibold">{t("benchmark.engineHint.ollama.notInstalledTitle")}</p>
          <p className="mt-1 opacity-80">
            {t("benchmark.engineHint.ollama.notInstalledBody")}
          </p>
          {nativeRt.install_url && (
            <a
              href={nativeRt.install_url}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-block rounded border border-amber-600/60 px-2 py-0.5 hover:bg-amber-900/40"
            >
              {t("benchmark.engineHint.ollama.downloadCta")}
            </a>
          )}
        </div>
      );
    }
    return (
      <p className="text-xs text-slate-500">
        {t("benchmark.engineHint.ollama.readyBefore")}{" "}
        <code className="text-slate-300">{selectedModel?.ollama_tag || t("benchmark.engineHint.ollama.theModel")}</code>{" "}
        {t("benchmark.engineHint.ollama.readyAfter")}
      </p>
    );
  }
  if (["vllm", "sglang", "tgi"].includes(engine)) {
    if (dockerRt && !dockerRt.ready) {
      return (
        <div className="rounded border border-amber-700/40 bg-amber-950/30 p-3 text-xs text-amber-100">
          <p className="font-semibold">{t("benchmark.engineHint.docker.requiredTitle", { engine })}</p>
          <p className="mt-1 opacity-80">
            {t("benchmark.engineHint.docker.requiredBody", { engine })}
          </p>
        </div>
      );
    }
    return (
      <p className="text-xs text-slate-500">
        {t("benchmark.engineHint.docker.firstRun")}
      </p>
    );
  }
  return null;
}

const ENGINE_SOURCE_LABEL = { gguf: "GGUF", ollama: "Ollama", hf_repo: "HF repo", api: "API", none: "—" };
const ENGINE_STATUS_COLOR = {
  ok: "text-emerald-400",
  moe: "text-yellow-400",
  partial: "text-amber-400",
  cpu: "text-slate-400",
  disk: "text-rose-400",
  fail: "text-rose-400",
  api: "text-indigo-400",
  nofile: "text-rose-400",
};
const SCORE_BAR_COLOR = (score) =>
  score >= 0.8 ? "bg-emerald-500" : score >= 0.5 ? "bg-amber-500" : score > 0 ? "bg-slate-500" : "bg-rose-900";

function EngineMatrix({ recs, loading, selectedEngine, onSelect }) {
  const t = useT();
  if (loading && recs.length === 0) {
    return (
      <div className="rounded border border-slate-800 bg-slate-900/30 p-2 text-center text-xs text-slate-500">
        {t("benchmark.engineMatrix.checking")}
      </div>
    );
  }
  // Mostrar solo motores locales + mejor API si hay alguna; no mostrar los cloud todos
  const local = recs.filter((r) => r.type !== "api");
  const bestApi = recs.filter((r) => r.type === "api" && r.score > 0)[0];
  const visible = bestApi ? [...local, bestApi] : local;

  return (
    <div className="overflow-hidden rounded border border-slate-800 bg-slate-900/30">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-1.5">
        <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
          {t("benchmark.engineMatrix.title")}
        </span>
        {loading && <span className="text-[10px] text-slate-600">{t("benchmark.engineMatrix.updating")}</span>}
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-slate-800/60 text-left text-[10px] uppercase tracking-wider text-slate-600">
            <th className="px-3 py-1.5">{t("benchmark.engineMatrix.colEngine")}</th>
            <th className="px-2 py-1.5">{t("benchmark.engineMatrix.colBestQuant")}</th>
            <th className="px-2 py-1.5">{t("benchmark.engineMatrix.colSource")}</th>
            <th className="px-2 py-1.5">{t("benchmark.engineMatrix.colRuntime")}</th>
            <th className="px-3 py-1.5">{t("benchmark.engineMatrix.colScore")}</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((r) => {
            const isSelected = r.engine_id === selectedEngine;
            const clickable = r.feasible && r.runtime_ready;
            return (
              <tr
                key={r.engine_id}
                onClick={() => clickable && onSelect(r.engine_id)}
                onKeyDown={(e) => {
                  if (clickable && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    onSelect(r.engine_id);
                  }
                }}
                role={clickable ? "button" : undefined}
                tabIndex={clickable ? 0 : undefined}
                aria-pressed={clickable ? isSelected : undefined}
                title={
                  !r.model_available
                    ? t("benchmark.engineMatrix.titleModelUnavailable")
                    : !r.runtime_ready
                    ? t("benchmark.engineMatrix.titleRuntimeMissing")
                    : !r.feasible
                    ? t("benchmark.engineMatrix.titleWontFit")
                    : t("benchmark.engineMatrix.titleClickSelect")
                }
                className={`border-b border-slate-800/40 transition-colors last:border-0 ${
                  isSelected
                    ? "bg-indigo-900/20"
                    : clickable
                    ? "cursor-pointer hover:bg-slate-800/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-400"
                    : "cursor-default opacity-50"
                }`}
              >
                <td className="px-3 py-1.5 font-medium">
                  {isSelected && <span className="mr-1 text-indigo-400">▶</span>}
                  {r.engine_name}
                </td>
                <td className={`px-2 py-1.5 font-mono ${ENGINE_STATUS_COLOR[r.status] || "text-slate-400"}`}>
                  {r.best_quant || "—"}
                  {r.status !== "ok" && r.status !== "api" && (
                    <span className="ml-1 text-[10px] opacity-70">({r.status})</span>
                  )}
                </td>
                <td className="px-2 py-1.5 text-slate-400">
                  {ENGINE_SOURCE_LABEL[r.model_source] || r.model_source}
                  {!r.model_available && <span className="ml-1 text-rose-400">✗</span>}
                </td>
                <td className="px-2 py-1.5">
                  {r.type === "api" ? (
                    <span className="text-indigo-400">{t("benchmark.engineMatrix.cloud")}</span>
                  ) : r.runtime_ready ? (
                    <span className="text-emerald-400">{t("benchmark.engineMatrix.ready")}</span>
                  ) : (
                    <span className="text-amber-500">{t("benchmark.engineMatrix.notInstalled")}</span>
                  )}
                </td>
                <td className="px-3 py-1.5">
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 w-16 overflow-hidden rounded bg-slate-800">
                      <div
                        className={`h-full transition-all ${SCORE_BAR_COLOR(r.score)}`}
                        style={{ width: `${r.score * 100}%` }}
                      />
                    </div>
                    <span className="text-[10px] tabular-nums text-slate-500">
                      {Math.round(r.score * 100)}
                    </span>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RunningPanel({ events, progress, running, failures }) {
  const t = useT();
  const logRef = useRef(null);
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [events]);

  return (
    <Card title={t("benchmark.running.title")}>
      {failures.map((f) => (
        <div
          key={f.run_id}
          role="alert"
          className="mb-3 break-words rounded border border-rose-700/40 bg-rose-950/40 p-3 text-sm text-rose-200"
        >
          <strong>{t("benchmark.running.failed", { quant: f.quant || "" })}</strong>{" "}
          {translateDetail(f.error, t)}
        </div>
      ))}
      <BootstrapProgress progress={progress} />
      <TokensProgress progress={progress} />

      <div
        ref={logRef}
        className="mt-4 h-72 overflow-y-auto rounded border border-slate-800 bg-black/60 p-3 font-mono text-[11px] leading-relaxed"
      >
        {events.length === 0 && (
          <p className="text-slate-600">
            {running ? t("benchmark.running.waiting") : t("benchmark.running.idle")}
          </p>
        )}
        {events.map((e, i) => (
          <LogLine key={i} evt={e} />
        ))}
      </div>
    </Card>
  );
}

function BootstrapProgress({ progress }) {
  const t = useT();
  if (progress.kind === "engine.install") {
    return (
      <PhasePanel label={t("benchmark.bootstrap.downloadingBinary")} progress={progress} color="indigo" />
    );
  }
  if (progress.kind === "model.download") {
    const label = {
      "model.verify": t("benchmark.bootstrap.verifyingModel"),
      "model.retry": t("benchmark.bootstrap.retryingModel", {
        attempt: progress.attempt,
        max: progress.max,
      }),
    }[progress.phase];
    if (label) {
      return (
        <div className="rounded border border-purple-700/40 bg-purple-950/20 p-3 text-sm text-purple-200">
          {label}
        </div>
      );
    }
    return (
      <PhasePanel label={t("benchmark.bootstrap.downloadingModel", { name: progress.name || "GGUF" })} progress={progress} color="purple" />
    );
  }
  if (progress.kind === "engine.ready") {
    return (
      <div className="rounded border border-emerald-700/40 bg-emerald-950/30 p-3 text-sm text-emerald-200">
        {t("benchmark.bootstrap.engineReady")}
      </div>
    );
  }
  return null;
}

function PhasePanel({ label, progress, color }) {
  const pct = progress.pct || 0;
  const dl = progress.downloaded || 0;
  const sz = progress.size || 0;
  const colors = {
    indigo: "border-indigo-700/40 bg-indigo-950/20 text-indigo-200",
    purple: "border-purple-700/40 bg-purple-950/20 text-purple-200",
  };
  return (
    <div className={`rounded border p-3 text-sm ${colors[color]}`}>
      <div className="flex items-center justify-between">
        <span>{label}</span>
        <span className="text-xs opacity-70">
          {fmtBytes(dl)}
          {sz ? ` / ${fmtBytes(sz)}` : ""} · {pct}%
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded bg-slate-800">
        <div
          className={`h-full transition-all ${color === "purple" ? "bg-purple-500" : "bg-indigo-500"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function TokensProgress({ progress }) {
  const t = useT();
  if (progress.kind !== "tokens") return null;
  const pct = progress.target ? Math.min(100, (progress.current / progress.target) * 100) : 0;
  return (
    <div>
      <div className="grid grid-cols-3 gap-4 pb-3">
        <Stat label={t("benchmark.tokens.ttft")} value={progress.ttft != null ? `${progress.ttft} ms` : "—"} tone="accent" />
        <Stat label={t("benchmark.tokens.tps")} value={progress.tps || "—"} tone="success" />
        <Stat
          label={t("benchmark.tokens.progress")}
          value={progress.target ? `${progress.current}/${progress.target}` : "—"}
        />
      </div>
      <div className="h-1.5 overflow-hidden rounded bg-slate-800">
        <div className="h-full bg-indigo-500 transition-all" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function fmtBytes(n) {
  if (!n) return "0";
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

function LogLine({ evt }) {
  if (evt.type === "log") {
    const color =
      evt.level === "error"
        ? "text-rose-400"
        : evt.level === "warn"
        ? "text-amber-300"
        : evt.level === "success"
        ? "text-emerald-300"
        : "text-slate-400";
    return <div className={color}>[log] {evt.text}</div>;
  }
  if (evt.type === "engine.install") {
    return (
      <div className="text-indigo-300">
        [bin] {evt.phase} {evt.pct != null ? `${evt.pct}%` : ""} {evt.name || ""}
      </div>
    );
  }
  if (evt.type === "model.download") {
    return (
      <div className="text-purple-300">
        [model] {evt.phase} {evt.pct != null ? `${evt.pct}%` : ""} {evt.name || ""}
      </div>
    );
  }
  if (evt.type === "engine.start") {
    // Show only the binary basename (e.g. "llama-server.exe"), never the full
    // absolute path — it would leak the OS username (PII) in the live log.
    const bin = evt.binary ? String(evt.binary).split(/[\\/]/).pop() : "";
    return <div className="text-cyan-300">[engine] start {bin}</div>;
  }
  if (evt.type === "engine.ready") {
    return <div className="text-emerald-300">[engine] ready · {evt.base_url}</div>;
  }
  if (evt.type === "phase") {
    return (
      <div className="text-indigo-300">
        [phase] {evt.phase}
        {evt.model ? ` · ${evt.model}` : ""}
        {evt.prompt ? ` · ${evt.prompt}` : ""}
        {evt.ttft_ms ? ` · ${evt.ttft_ms}ms` : ""}
        {evt.score != null ? ` · score=${evt.score}` : ""}
        {evt.method ? ` (${evt.method})` : ""}
      </div>
    );
  }
  if (evt.type === "tokens") {
    return (
      <div className="text-emerald-300">
        [tok] {evt.current}/{evt.target} · {evt.tps_current} tok/s
      </div>
    );
  }
  if (evt.type === "result") {
    return (
      <div className="text-purple-300">
        [result] {evt.result.prompt_id} · ttft={evt.result.ttft_ms}ms · tps={evt.result.tps}
      </div>
    );
  }
  if (evt.type === "start") {
    return <div className="text-slate-300">[start] run={evt.run_id} total={evt.total}</div>;
  }
  if (evt.type === "done") {
    return (
      <div className={evt.error ? "text-rose-400" : "text-slate-300"}>
        [done] run={evt.run_id}
        {evt.cancelled ? " · cancelled" : ""}
        {evt.error ? ` · ${evt.error}` : ""}
      </div>
    );
  }
  return <div className="text-slate-500">{JSON.stringify(evt)}</div>;
}
