// La configuración que InferBench recomienda, contada desde los datos del optimizador.
import { QuantName, Verdict, useEngineName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { VERDICTS, quantLevel } from "../../lib/domain.js";
import { formatGb, formatNumber, tokensToWords } from "../../lib/format.js";
import { compressionOfKv, measureLink, placementOf, technicalParams } from "../../lib/modelGuide.js";
import { Button, Callout, Card, CodeBlock, CopyButton, Disclosure, ErrorState, Facts, Loading, Section, Term } from "../../ui/index.js";

function Placement({ config, model }) {
  const { t } = useI18n();
  const { kind, layers, total, experts, disk } = placementOf(config, model);
  return (
    <p className="max-w-prose">
      {t(`models.placement.${kind}`, { layers, total, experts })}
      {kind === "experts" && layers != null && layers < total && ` ${t("models.placement.alsoLayers", { layers, total })}`}
      {disk && ` ${t("models.placement.disk")}`}
    </p>
  );
}

function PlanCard({ model, plan }) {
  const { t, lang } = useI18n();
  const engineName = useEngineName();
  const { config, quant, status, replaced } = plan;
  const kv = compressionOfKv(config.kv_cache);
  return (
    <Card className="flex flex-col gap-5">
      <Verdict status={status} />
      {replaced ? (
        <p className="max-w-prose">{t("models.plan.replaced", { ideal: config.quant })}</p>
      ) : (
        <Placement config={config} model={model} />
      )}
      <Facts
        items={[
          { label: <Term k="quant">{t("models.plan.version")}</Term>, key: "quant", value: <QuantName quant={quant} /> },
          // Con otra versión, estas cifras ya no son las suyas.
          !replaced && { label: t("models.plan.memory"), value: formatGb(config.estimated_total_gb, lang) },
          !replaced && {
            label: <Term k="context" />,
            key: "context",
            value: t("models.plan.contextValue", {
              tokens: formatNumber(config.context_len, lang),
              words: formatNumber(tokensToWords(config.context_len), lang),
            }),
          },
          !replaced &&
            kv && { label: <Term k="kv">{t("models.plan.kv")}</Term>, key: "kv", value: t(`models.preset.name.${kv}`) },
          { label: <Term k="engine" />, key: "engine", value: engineName(config.engine) },
        ]}
      />
      {!replaced && (
        <Disclosure title={t("models.plan.technical")}>
          <div className="flex flex-col items-start gap-3">
            <CodeBlock label={t("models.plan.technical")} className="w-full">
              {technicalParams(config)}
            </CodeBlock>
            <CopyButton text={technicalParams(config)} label={t("models.plan.copy")} />
          </div>
        </Disclosure>
      )}
    </Card>
  );
}

// Bajar la calidad para ganar velocidad: se ofrece, diciendo lo que cuesta.
function Faster({ model, config }) {
  const { t } = useI18n();
  return (
    <Callout
      title={t("models.plan.fasterTitle")}
      actions={
        <Button
          size="sm"
          to={measureLink({
            model: model.id,
            quant: config.quant,
            engine: config.engine,
            compression: compressionOfKv(config.kv_cache),
          })}
        >
          {t("models.plan.measureThis", { quant: config.quant })}
        </Button>
      }
    >
      {t("models.plan.faster", {
        quant: config.quant,
        verdict: t(`domain.verdict.label.${config.status}`).toLowerCase(),
      })}{" "}
      {t(quantLevel(config.quant) === "minimal" ? "models.plan.costMinimal" : "models.plan.costReduced")}
    </Callout>
  );
}

// `other`: motor con el que sí se puede cuando llama.cpp no tiene fichero.
export function PlanSection({ model, plan, pending, error, onRetry, other }) {
  const { t } = useI18n();
  const smooth = VERDICTS[plan?.status]?.tone === "ok";
  return (
    <Section
      title={t("models.plan.title")}
      description={plan ? `${t(smooth ? "models.plan.lead" : "models.plan.leadSlow")} ${t("models.plan.opens")}` : undefined}
    >
      {pending && <Loading label={t("models.plan.loading")} />}
      {!pending && !plan && error && <ErrorState error={error} onRetry={onRetry} />}
      {!pending && !plan && !error && (
        <Callout tone="warn" title={t(other ? "models.plan.otherTitle" : "models.plan.noneTitle")}>
          {other
            ? t("models.plan.other", { engine: other.name })
            : t(model.hf_gguf ? "models.plan.none" : "models.plan.noneFile")}
        </Callout>
      )}
      {plan && (
        <>
          <PlanCard model={model} plan={plan} />
          {plan.lowQuality && (
            <Callout tone="warn" title={t("models.plan.lowTitle")}>
              {t("models.plan.low", { quant: plan.quant })}
            </Callout>
          )}
          {plan.faster && <Faster model={model} config={plan.faster} />}
        </>
      )}
    </Section>
  );
}
