// Cómo va (o cómo ha quedado) cada versión de una comparación.
import { useI18n } from "../../i18n/index.jsx";
import { QuantName, RunStatus, Score } from "../../components/domain.jsx";
import { formatMs, formatSpeed } from "../../lib/format.js";
import { Badge, DataTable } from "../../ui/index.js";

// rows: las de versionRows(). best: la versión que compensa, si se sabe.
export function VersionsTable({ rows, best }) {
  const { t, lang } = useI18n();
  return (
    <DataTable
      caption={t("measure.versions.caption")}
      rows={rows}
      rowKey={(r) => r.quant}
      columns={[
        {
          key: "quant",
          header: t("measure.table.version"),
          rowHeader: true,
          render: (r) => (
            <span className="flex flex-wrap items-center gap-2">
              <QuantName quant={r.quant} />
              {r.quant === best && <Badge tone="accent">{t("measure.versions.best")}</Badge>}
              {r.measured && <span className="text-sm text-warn">{t("measure.versions.substituted", { quant: r.measured })}</span>}
            </span>
          ),
        },
        {
          key: "state",
          header: t("measure.versions.state"),
          render: (r) => (r.state === "pending" ? <Badge>{t("measure.versions.pending")}</Badge> : <RunStatus status={r.state} />),
        },
        { key: "tps", header: t("measure.table.speed"), term: "speed", align: "right", render: (r) => formatSpeed(r.tps, lang) },
        { key: "ttft", header: t("measure.table.wait"), term: "ttft", align: "right", render: (r) => formatMs(r.ttft, lang) },
        { key: "quality", header: t("measure.table.score"), term: "score", align: "right", render: (r) => <Score value={r.quality} /> },
      ]}
    />
  );
}
