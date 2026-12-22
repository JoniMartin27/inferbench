import { SearchX } from "lucide-react";
import { ModelUses, Verdict } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { formatGb, formatParams } from "../../lib/format.js";
import { pickRecommended } from "../../lib/home.js";
import { useModules } from "../../state/modules.jsx";
import { useRecommendations } from "../../state/queries.js";
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  Meta,
  Section,
  TextLink,
} from "../../ui/index.js";

export function Recommended({ compat }) {
  const { t, lang } = useI18n();
  const { isEnabled } = useModules();
  const recommendations = useRecommendations();
  const error = recommendations.error ?? compat.error;
  const loading = recommendations.isPending || compat.isPending;
  const rows = pickRecommended(recommendations.data, compat.data);

  const body = () => {
    if (loading) return <Loading />;
    if (error && !rows.length) {
      const retry = () => {
        recommendations.refetch();
        compat.refetch();
      };
      return <ErrorState error={error} onRetry={retry} />;
    }
    if (!rows.length) {
      return (
        <EmptyState icon={SearchX} title={t("home.recommended.empty")}>
          {t("home.recommended.emptyHint")}
        </EmptyState>
      );
    }
    return (
      <Card as="ul" padded={false} className="divide-y divide-line">
        {rows.map(({ model, status, totalGb }) => (
          <li key={model.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <TextLink to={`/models/m/${encodeURIComponent(model.id)}`}>{model.name}</TextLink>
                <Verdict status={status} />
              </div>
              <Meta className="mt-1 text-sm">
                {formatParams(model.params_b, lang)}
                {totalGb != null && t("models.list.needs", { size: formatGb(totalGb, lang) })}
                <ModelUses model={model} />
              </Meta>
            </div>
            <div className="flex gap-2">
              {isEnabled("benchmark") && (
                <Button
                  size="sm"
                  to={`/measure?model=${encodeURIComponent(model.id)}`}
                  aria-label={t("home.recommended.measureModel", { model: model.name })}
                >
                  {t("home.recommended.measure")}
                </Button>
              )}
              {isEnabled("serve") && (
                <Button
                  size="sm"
                  to={`/use?model=${encodeURIComponent(model.id)}`}
                  aria-label={t("home.recommended.useModel", { model: model.name })}
                >
                  {t("home.recommended.use")}
                </Button>
              )}
            </div>
          </li>
        ))}
      </Card>
    );
  };

  return (
    <Section
      title={t("home.recommended.title")}
      actions={<TextLink to="/models">{t("home.recommended.all")}</TextLink>}
    >
      {body()}
    </Section>
  );
}
