// Unos pocos modelos por los que empezar, cada uno con la versión que mejor le va a este equipo.
import { Damage, ModelUses, QuantName, useEngineName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { pickRecommended } from "../../lib/catalog.js";
import { modelUses } from "../../lib/domain.js";
import { formatGb, formatParams, formatPercent } from "../../lib/format.js";
import { Callout, Card, QueryState, Section, Switch, Term } from "../../ui/index.js";
import { ModelRow } from "./ModelList.jsx";
import { useBestConfigs } from "../../state/catalog.js";

function MeasuredLoss({ damage }) {
  const { t, lang } = useI18n();
  if (!damage) return null;
  if (damage.es_referencia) return <span className="text-muted">{t("models.recommended.isReference")}</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Damage sameTop={damage.same_top_pct} />
      <span className="text-muted">
        {t("models.recommended.sameAs", {
          pct: formatPercent(damage.same_top_pct, lang),
          quant: damage.referencia,
        })}
      </span>
    </span>
  );
}

export function Recommended({ low, onLow }) {
  const { t, lang } = useI18n();
  const engineName = useEngineName();
  const query = useBestConfigs({ low });
  return (
    <Section
      title={t("models.recommended.title")}
      description={
        <>
          {t("models.recommended.lead")} <Term k="params">{t("models.recommended.sizeHint")}</Term>
        </>
      }
    >
      <QueryState query={query} loadingLabel={t("models.recommended.loading")}>
        {(all) => {
          const rows = pickRecommended(all);
          if (!rows.length) return <Callout>{t("models.recommended.none")}</Callout>;
          return (
            <Card as="ul" padded={false} className="overflow-hidden">
              {rows.map(({ model, config, measured_damage: damage }) => (
                <ModelRow
                  key={model.id}
                  model={model}
                  meta={[
                    formatParams(model.params_b, lang),
                    modelUses(model).length > 0 && <ModelUses key="uses" model={model} />,
                    model.tags.includes("popular") && t("models.list.popular"),
                    config.engine !== "llamacpp" && t("models.recommended.with", { engine: engineName(config.engine) }),
                  ]}
                  note={
                    <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <QuantName quant={config.quant} />
                      <MeasuredLoss damage={damage} />
                    </span>
                  }
                  needs={formatGb(config.estimated_total_gb, lang)}
                  status={config.status}
                />
              ))}
            </Card>
          );
        }}
      </QueryState>
      <Switch
        checked={low}
        onChange={onLow}
        label={t("models.recommended.low")}
        help={t("models.recommended.lowHelp")}
      />
    </Section>
  );
}
