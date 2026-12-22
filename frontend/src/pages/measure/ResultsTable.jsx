// Una fila por pregunta contestada. Por defecto, lo que se entiende sin saber del tema; el resto
// de medidas, con un botón.
import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../i18n/index.jsx";
import { PromptName, Score } from "../../components/domain.jsx";
import { NO_DATA, formatGb, formatMs, formatNumber, formatSpeed } from "../../lib/format.js";
import { sortPrompts } from "../../lib/domain.js";
import { Badge, Button, DataTable, Mono } from "../../ui/index.js";

// Un 0 en estas columnas es «no medido», no un cero.
const positive = (v) => (v > 0 ? v : null);

function Spread({ value, std, format }) {
  const { lang } = useI18n();
  return (
    <>
      {format(value, lang)}
      {std > 0 && value != null && <span className="ml-1.5 text-sm text-muted">±{formatNumber(std, lang, std < 10 ? 1 : 0)}</span>}
    </>
  );
}

export function ResultsTable({ results, showVersion, substitutions = {}, cloud }) {
  const { t, lang } = useI18n();
  const [full, setFull] = useState(false);
  const order = sortPrompts([...new Set(results.map((r) => r.prompt_id))]);
  const quantOf = (r) => substitutions[r.run_id] ?? r.quant;

  const columns = [
    {
      key: "prompt",
      header: t("measure.table.question"),
      rowHeader: true,
      sort: (r) => order.indexOf(r.prompt_id),
      render: (r) => (
        <span className="flex flex-wrap items-center gap-2">
          <PromptName id={r.prompt_id} />
          {r.error && (
            <Badge tone={r.error === "cancelled" ? "neutral" : "bad"}>
              {t(r.error === "cancelled" ? "measure.table.stopped" : "measure.table.failed")}
            </Badge>
          )}
        </span>
      ),
    },
    showVersion && {
      key: "quant",
      header: t("measure.table.version"),
      sort: quantOf,
      render: (r) => <Mono>{quantOf(r)}</Mono>,
    },
    {
      key: "tps",
      header: t("measure.table.speed"),
      term: "speed",
      align: "right",
      descFirst: true,
      sort: (r) => (r.error ? null : r.tps),
      render: (r) => (r.error ? NO_DATA : <Spread value={positive(r.tps)} std={r.tps_std} format={formatSpeed} />),
    },
    {
      key: "ttft",
      header: t("measure.table.wait"),
      term: "ttft",
      align: "right",
      sort: (r) => (r.error ? null : r.ttft_ms),
      render: (r) => (r.error ? NO_DATA : <Spread value={positive(r.ttft_ms)} std={full ? r.ttft_std : 0} format={formatMs} />),
    },
    {
      key: "quality",
      header: t("measure.table.score"),
      term: "score",
      align: "right",
      descFirst: true,
      sort: (r) => (r.error ? null : r.quality),
      render: (r) => <Score value={r.error ? null : r.quality} />,
    },
    ...(full
      ? [
          {
            key: "prefill",
            header: t("measure.table.reading"),
            term: "prefill",
            align: "right",
            render: (r) => formatSpeed(positive(r.prefill_tps), lang),
          },
          // De un modelo en la nube, la memoria sería la de este equipo: no dice nada.
          !cloud && { key: "vram", header: t("measure.table.vram"), term: "vram", align: "right", render: (r) => formatGb(positive(r.vram_gb), lang) },
          !cloud && { key: "ram", header: t("measure.table.ram"), align: "right", render: (r) => formatGb(positive(r.ram_gb), lang) },
          { key: "tokens", header: t("measure.table.tokens"), term: "token", align: "right", render: (r) => formatNumber(positive(r.ctx_used), lang) },
          { key: "n", header: t("measure.table.repeats"), align: "right", render: (r) => formatNumber(positive(r.n_samples), lang) },
        ]
      : []),
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-3">
      <DataTable
        caption={t("measure.table.caption")}
        columns={columns}
        rows={results}
        rowKey={(r) => `${r.run_id}-${r.prompt_id}`}
      />
      <Button size="sm" variant="ghost" className="-ml-3 self-start" icon={full ? ChevronUp : ChevronDown} aria-expanded={full} onClick={() => setFull((v) => !v)}>
        {t(full ? "measure.table.less" : "measure.table.more")}
      </Button>
    </div>
  );
}
