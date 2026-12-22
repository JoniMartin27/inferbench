// Pruebas ya hechas con este modelo.
import { useState } from "react";
import { Gauge } from "lucide-react";
import { QuantName, RunStatus, Score, useEngineName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { formatDateTime, formatSpeed } from "../../lib/format.js";
import { runsOfModel } from "../../lib/modelGuide.js";
import { average } from "../../lib/runs.js";
import { useModules } from "../../state/modules.jsx";
import { useCompareRuns, useHistory } from "../../state/queries.js";
import { Button, DataTable, EmptyState, QueryState, Section, TextLink } from "../../ui/index.js";

const PAGE = 5;
const COMPARE = 4;

function RunsTable({ runs }) {
  const { t, lang } = useI18n();
  const engineName = useEngineName();
  const [all, setAll] = useState(false);
  const shown = all ? runs : runs.slice(0, PAGE);
  // La lista de pruebas no trae las medidas: se piden las de las que se ven.
  const { data: details } = useCompareRuns(shown.map((r) => r.id));
  const resultsOf = (run) => details?.find((d) => d.run.id === run.id)?.results ?? [];
  const comparable = runs.filter((r) => r.status === "done").slice(0, COMPARE);

  return (
    <>
      <DataTable
        className="relative"
        caption={t("models.runs.table")}
        rows={shown}
        rowKey={(r) => r.id}
        columns={[
          {
            key: "date",
            header: t("models.runs.date"),
            rowHeader: true,
            className: "whitespace-nowrap",
            sort: (r) => r.ts,
            descFirst: true,
            render: (r) => <TextLink to={`/results/${r.id}`}>{formatDateTime(r.ts, lang)}</TextLink>,
          },
          { key: "quant", header: t("models.versions.version"), render: (r) => <QuantName quant={r.quant} /> },
          { key: "engine", header: t("models.runs.engine"), render: (r) => engineName(r.engine) },
          {
            key: "speed",
            header: t("models.runs.speed"),
            term: "speed",
            align: "right",
            className: "whitespace-nowrap",
            sort: (r) => average(resultsOf(r), "tps"),
            descFirst: true,
            render: (r) => formatSpeed(average(resultsOf(r), "tps"), lang),
          },
          {
            key: "score",
            header: t("models.runs.score"),
            term: "score",
            align: "right",
            className: "whitespace-nowrap",
            sort: (r) => average(resultsOf(r), "quality"),
            descFirst: true,
            render: (r) => <Score value={average(resultsOf(r), "quality")} bar={false} />,
          },
          { key: "status", header: t("models.runs.status"), render: (r) => <RunStatus status={r.status} /> },
        ]}
      />
      <div className="flex flex-wrap items-center gap-3">
        {comparable.length > 1 && (
          <Button to={`/results/compare?ids=${comparable.map((r) => r.id).join(",")}`}>
            {t("models.runs.compare", { n: comparable.length })}
          </Button>
        )}
        {runs.length > shown.length && (
          <Button variant="ghost" onClick={() => setAll(true)}>
            {t("models.runs.all", { n: runs.length })}
          </Button>
        )}
      </div>
      <p className="max-w-prose text-sm text-muted">{t("models.runs.note")}</p>
    </>
  );
}

export function RunsSection({ model }) {
  const { t } = useI18n();
  const { isEnabled } = useModules();
  const history = useHistory();
  if (!isEnabled("history")) {
    return (
      <Section title={t("models.runs.title")}>
        <p className="text-muted">
          {t("models.runs.off")} <TextLink to="/settings/modules">{t("models.runs.turnOn")}</TextLink>
        </p>
      </Section>
    );
  }
  return (
    <Section title={t("models.runs.title")}>
      <QueryState query={history}>
        {(data) => {
          const runs = runsOfModel(data, model);
          return runs.length ? (
            <RunsTable runs={runs} />
          ) : (
            <EmptyState icon={Gauge} title={t("models.runs.empty")}>
              {t("models.runs.emptyBody")}
            </EmptyState>
          );
        }}
      </QueryState>
    </Section>
  );
}
