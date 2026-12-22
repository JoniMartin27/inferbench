// Todo lo que la página «Nueva prueba» sabe: lo que se ha elegido, lo que se enviaría y lo que
// falta. Los apartados de la página lo reciben ya calculado.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { COMPRESSION_KV } from "../../lib/benchmarkConfig.js";
import { DEFAULT_COMPAT, ENGINES, isCloud, isImageModel } from "../../lib/domain.js";
import { engineOptions, optionError } from "../../lib/engineOptions.js";
import {
  EMPTY_MEASURE,
  blockers,
  choosesVersion,
  lacksSource,
  recommendedQuant,
  resolveForm,
  usesLocalFile,
} from "../../lib/measureForm.js";
import { fixExpertVersions } from "../../lib/modelGuide.js";
import { useBenchmark } from "../../state/benchmark.jsx";
import { useDraft } from "../../state/prefs.jsx";
import { useQuality } from "../../state/quality.jsx";
import { useBestConfigs } from "../../state/catalog.js";
import { useApiKeys, useEngines, useLocalModels, useModels, useOptimize, useQuants } from "../../state/queries.js";
import { useServe } from "../../state/serve.js";

function useDebounced(value, ms = 400) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}

// Al cambiar la compresión o el contexto se vuelve a preguntar por las mismas versiones: se
// siguen enseñando las anteriores hasta que llegan las nuevas.
function useStableQuants(params) {
  const query = useQuants(params);
  const last = useRef(null);
  const id = `${params.engine}/${params.modelId}`;
  if (query.data) last.current = { id, data: query.data };
  return { ...query, data: query.data ?? (last.current?.id === id ? last.current.data : undefined) };
}

export function useMeasureForm() {
  const [form, setForm] = useDraft("measure", EMPTY_MEASURE);
  // Claves escritas para una sola prueba, por proveedor. Solo en memoria: nunca en un borrador.
  const [typedKeys, setTypedKeys] = useState({});
  const typedKey = typedKeys[form.engine] ?? "";
  const patch = useCallback((changes) => setForm((f) => ({ ...f, ...changes })), [setForm]);

  const { data: models } = useModels();
  const { data: files } = useLocalModels();
  const { data: engines } = useEngines({ poll: true });
  const { data: keys } = useApiKeys();
  const serve = useServe();
  const quality = useQuality();
  const benchmark = useBenchmark();

  const model = models?.find((m) => m.id === form.model);
  const usesFile = usesLocalFile(form);
  const localFile = usesFile ? files?.find((f) => f.path === form.local.path) : undefined;
  const engine = engines?.find((e) => e.meta.id === form.engine);

  const contextOption = engineOptions(form.engine, "benchmark").find((o) => o.key === "contextLen");
  const typed = useDebounced(form.options.contextLen);
  const contextLen =
    contextOption && typed && !optionError(contextOption, typed) ? Number(typed) : DEFAULT_COMPAT.contextLen;
  const kvCache = ENGINES[form.engine]?.kv ? COMPRESSION_KV[form.compression].kvK : DEFAULT_COMPAT.kvCache;

  const versioned = choosesVersion(form) && !!model && !isImageModel(model) && !lacksSource(form, model);
  const modelId = versioned ? form.model : null;
  const quantsQuery = useStableQuants({ engine: form.engine, modelId, kvCache, contextLen });
  const optimize = useOptimize(form.engine, modelId);
  // La recomendada en la ficha y en Usar; `optimize` baja la calidad lo que haga falta para que quepa.
  const safe = useBestConfigs();
  const optimal =
    safe.data?.find((r) => r.model.id === modelId && r.config.engine === form.engine)?.config.quant ??
    (optimize.data?.config.feasible ? optimize.data.config.quant : null);
  const best = optimize.data?.config;
  const quants = useMemo(
    () => (versioned && quantsQuery.data ? fixExpertVersions(quantsQuery.data, best) : undefined),
    [versioned, quantsQuery.data, best],
  );
  const checking = versioned && ((!quants && quantsQuery.isPending) || optimize.isPending || safe.isPending);

  const resolved = useMemo(
    () => resolveForm(form, { model, quants, optimal, localFile }),
    [form, model, quants, optimal, localFile],
  );
  const pending = blockers(form, {
    resolved,
    model,
    unknownModel: !!models && !model && !!form.model && choosesVersion(form),
    engine,
    quants,
    checking,
    keys,
    typedKey,
    serveActive: serve.ready || serve.loading,
    busy: benchmark.busy,
    measuringLoss: !!quality.job,
  });

  return {
    form,
    setForm,
    patch,
    resolved,
    pending,
    model,
    models,
    files,
    localFile,
    usesFile,
    cloud: isCloud(form.engine),
    engine,
    engines,
    keys,
    typedKey,
    setTypedKey: (key) => setTypedKeys((all) => ({ ...all, [form.engine]: key })),
    versioned,
    quants,
    quantsError: quantsQuery.error,
    retryQuants: quantsQuery.refetch,
    recommended: versioned && quants ? recommendedQuant(quants, optimal) : null,
    checking,
    kvCache,
    contextLen,
  };
}
