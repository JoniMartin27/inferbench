// Ficha de un modelo de texto: reúne los cálculos y reparte la página en secciones.
import { useI18n } from "../../i18n/index.jsx";
import { DEFAULT_COMPAT } from "../../lib/domain.js";
import { compressionOfKv, engineRows, fixExpertVersions, measureLink, planFor } from "../../lib/modelGuide.js";
import { useModelEngines, useOptimize, useQuants } from "../../state/queries.js";
import { Button, Page } from "../../ui/index.js";
import { EnginesSection } from "./EnginesSection.jsx";
import { FactsSection } from "./FactsSection.jsx";
import { HubNotice, RemoveFromList } from "./HubModel.jsx";
import { PlanSection } from "./PlanSection.jsx";
import { RunsSection } from "./RunsSection.jsx";
import { VerdictSection } from "./VerdictSection.jsx";
import { VersionsSection } from "./VersionsSection.jsx";
import { useBestConfigs, useCatalog } from "../../state/catalog.js";

// La mejor configuración sin bajar de la calidad recomendada. Las del catálogo vienen todas juntas;
// las de un modelo de Hugging Face se piden aparte, porque no se recomienda.
function useSafeConfig(model) {
  const fromHub = model.source === "hf";
  const all = useBestConfigs();
  const own = useOptimize("llamacpp", model.id, { qualityFloor: true, enabled: fromHub });
  if (fromHub) return { isPending: own.isPending, data: own.data?.config };
  return { isPending: all.isPending, data: all.data?.find((r) => r.model.id === model.id)?.config };
}

function usePlan(model) {
  const safe = useSafeConfig(model);
  const best = useOptimize("llamacpp", model.id);
  const versions = useQuants({
    engine: "llamacpp",
    modelId: model.id,
    kvCache: DEFAULT_COMPAT.kvCache,
    contextLen: DEFAULT_COMPAT.contextLen,
  });
  const list = versions.data && fixExpertVersions(versions.data, best.data?.config);
  const pending = safe.isPending || best.isPending;
  return {
    pending,
    error: best.error,
    retry: best.refetch,
    versions: { ...versions, data: list },
    plan: pending
      ? null
      : planFor({
          model,
          safe: safe.data,
          best: best.data?.config,
          versions: list,
        }),
  };
}

export function TextModel({ model, frame }) {
  const { t } = useI18n();
  const catalog = useCatalog();
  const row = catalog.data?.find((r) => r.model.id === model.id);
  const { pending, error, retry, versions, plan } = usePlan(model);
  const enginesQuery = useModelEngines(model.id);
  const ollamaCatalog = useCatalog({ engine: "ollama" });
  const ollama = ollamaCatalog.data?.find((r) => r.model.id === model.id);
  const engines = engineRows(enginesQuery.data, model, {
    llamacpp: plan && { status: plan.status, quant: plan.quant },
    // Ollama descarga una versión fija, parecida a la que supone la lista. El backend lo puntúa
    // con la que haga falta para que quepa, que no es la que se descarga.
    ollama: ollama && { status: ollama.status, quant: null },
  });

  // Sin fichero para llama.cpp se puede medir con otro motor, pero Usar solo carga los suyos.
  const other = plan ? null : engines.find((e) => e.canMeasure);
  const waiting = pending || (!plan && (enginesQuery.isPending || ollamaCatalog.isPending));
  const why = t(row?.status === "fail" ? "models.page.blockedSize" : "models.page.blockedFile");
  const measureTo = plan
    ? measureLink({
        model: model.id,
        quant: plan.quant,
        engine: plan.config.engine,
        compression: plan.replaced ? null : compressionOfKv(plan.config.kv_cache),
      })
    : other && measureLink({ model: model.id, engine: other.id });
  const chatParams = new URLSearchParams({ model: model.id });
  if (plan?.config.engine === "llamacpp") chatParams.set("quant", plan.quant);

  return (
    <Page
      {...frame}
      actions={
        <>
          <Button
            variant="primary"
            to={measureTo || undefined}
            loading={waiting}
            blocked={!waiting && !measureTo ? why : null}
          >
            {t("common.measure")}
          </Button>
          <Button
            to={plan && model.hf_gguf ? `/use?${chatParams}` : undefined}
            loading={pending}
            // El motivo no se repite si los dos botones están parados por lo mismo.
            blocked={!pending && !(plan && model.hf_gguf) ? (measureTo ? t("models.page.blockedUse") : t("models.page.blockedToo")) : null}
          >
            {t("common.useModel")}
          </Button>
        </>
      }
    >
      {model.source === "hf" && <HubNotice model={model} />}
      <VerdictSection model={model} row={row} query={catalog} plan={plan} />
      <PlanSection model={model} plan={plan} pending={pending} error={error} onRetry={retry} other={other} />
      <VersionsSection model={model} query={versions} recommended={plan?.config.engine === "llamacpp" ? plan.quant : null} />
      <EnginesSection model={model} query={pending || ollamaCatalog.isPending ? { isPending: true } : enginesQuery} rows={engines} />
      <RunsSection model={model} />
      <FactsSection model={model} />
      {model.source === "hf" && <RemoveFromList model={model} />}
    </Page>
  );
}
