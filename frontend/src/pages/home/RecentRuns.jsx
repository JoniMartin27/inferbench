import { Link } from "react-router";
import { ChevronRight } from "lucide-react";
import { QuantName, RunStatus, useEngineName, useModelName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { formatRelative } from "../../lib/format.js";
import { parseRun } from "../../lib/runs.js";
import { useHistory } from "../../state/queries.js";
import { Card, Meta, QueryState, Section, TextLink } from "../../ui/index.js";

export function RecentRuns() {
  const { t, lang } = useI18n();
  const history = useHistory();
  const modelName = useModelName();
  const engineName = useEngineName();
  return (
    <Section
      title={t("home.recent.title")}
      actions={history.data?.length > 0 && <TextLink to="/results">{t("home.recent.all")}</TextLink>}
    >
      <QueryState
        query={history}
        empty={(rows) => !rows.length && <p className="text-muted">{t("home.recent.empty")}</p>}
      >
        {(rows) => (
          <Card as="ul" padded={false} className="divide-y divide-line overflow-hidden">
            {rows.slice(0, 5).map((row) => {
              const run = parseRun(row);
              return (
                <li key={run.id}>
                  <Link
                    to={`/results/${encodeURIComponent(run.id)}`}
                    className="flex items-center justify-between gap-4 px-5 py-3 hover:bg-surface-2 focus-visible:-outline-offset-2"
                  >
                    <span className="min-w-0">
                      <span className="block break-words font-semibold">
                        {/* En la nube y en Ollama `model` no es un id del catálogo. */}
                        {modelName(run.model)}
                      </span>
                      <Meta className="text-sm">
                        {run.quant && <QuantName quant={run.quant} />}
                        {engineName(run.engine)}
                        {formatRelative(run.ts, lang)}
                      </Meta>
                    </span>
                    <span className="flex shrink-0 items-center gap-3">
                      <RunStatus status={run.status} />
                      <ChevronRight size={18} className="text-muted" aria-hidden />
                    </span>
                  </Link>
                </li>
              );
            })}
          </Card>
        )}
      </QueryState>
    </Section>
  );
}
