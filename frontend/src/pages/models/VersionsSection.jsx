// Versiones comprimidas de este modelo: cuáles existen, cómo irían y cuánto pierden de verdad.
import { Damage, QuantName, Verdict } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { canRunStatus, quantBits, verdictRank } from "../../lib/domain.js";
import { NO_DATA, formatGb, formatNumber, formatPercent } from "../../lib/format.js";
import { lossByQuant, measureLink } from "../../lib/modelGuide.js";
import { useQualityResults } from "../../state/queries.js";
import { Badge, Button, Callout, DataTable, QueryState, Section, Term, TextLink } from "../../ui/index.js";
import { useNarrow } from "./useNarrow.js";

function Loss({ measure }) {
  const { t, lang } = useI18n();
  if (!measure) return <span className="text-muted">{NO_DATA}</span>;
  if (measure.es_referencia) return <span className="text-muted">{t("models.versions.reference")}</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Damage sameTop={measure.same_top_pct} />
      <span className="text-sm text-muted">{t("models.versions.same", { pct: formatPercent(measure.same_top_pct, lang) })}</span>
    </span>
  );
}

function VersionsTable({ model, rows, recommended }) {
  const { t, lang } = useI18n();
  const narrow = useNarrow();
  const { data: results } = useQualityResults();
  const losses = lossByQuant(results, model);
  const measured = Object.keys(losses).length > 0;
  const lossOf = (row) => losses[row.quant.toUpperCase()];
  const missing = rows.filter((r) => r.status === "nofile");
  const listed = rows.filter((r) => r.status !== "nofile");

  const columns = [
    {
      key: "quant",
      header: t("models.versions.version"),
      term: "quant",
      rowHeader: true,
      sort: (r) => quantBits(r.quant),
      descFirst: true,
      render: (r) => (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <QuantName quant={r.quant} />
          {r.quant === recommended && <Badge tone="accent">{t("models.versions.recommended")}</Badge>}
          {narrow && <Verdict status={r.status} />}
          {narrow && lossOf(r) && <Loss measure={lossOf(r)} />}
        </span>
      ),
    },
    {
      key: "size",
      header: t("models.versions.size"),
      align: "right",
      sort: (r) => r.size_gb,
      descFirst: true,
      render: (r) => formatGb(r.size_gb, lang),
    },
    !narrow && {
      key: "status",
      header: t("models.versions.status"),
      sort: (r) => verdictRank(r.status),
      render: (r) => <Verdict status={r.status} />,
    },
    measured && !narrow && {
      key: "loss",
      header: t("models.versions.loss"),
      term: "compressionLoss",
      sort: (r) => (lossOf(r)?.es_referencia ? 100 : lossOf(r)?.same_top_pct),
      descFirst: true,
      render: (r) => <Loss measure={lossOf(r)} />,
    },
    {
      key: "action",
      header: <span className="sr-only">{t("models.versions.action")}</span>,
      align: "right",
      render: (r) =>
        canRunStatus(r.status) && (
          <Button size="sm" to={measureLink({ model: model.id, quant: r.quant })}>
            {t("models.versions.measure")}
            <span className="sr-only"> {r.quant}</span>
          </Button>
        ),
    },
  ].filter(Boolean);

  if (!listed.length) return <Callout>{t("models.versions.none")}</Callout>;
  return (
    <>
      {/* relative: si no, los textos solo para lector de pantalla ensanchan la página entera. */}
      <DataTable className="relative" caption={t("models.versions.table")} columns={columns} rows={listed} rowKey={(r) => r.quant} />
      <div className="flex max-w-prose flex-col gap-2 text-sm text-muted">
        <p>{t("models.versions.bits", { bits: formatNumber(quantBits("Q4_K_M"), lang, 1) })}</p>
        {missing.length > 0 && (
          <p>
            {t("models.versions.missing", { n: missing.length })} {missing.map((r) => r.quant).join(", ")}.
          </p>
        )}
        {!measured && (
          <p>
            {t("models.versions.notMeasured")}{" "}
            <TextLink to={`/measure/compression?model=${encodeURIComponent(model.id)}`}>{t("models.versions.measureLoss")}</TextLink>
          </p>
        )}
      </div>
    </>
  );
}

export function VersionsSection({ model, query, recommended }) {
  const { t } = useI18n();
  return (
    <Section title={t("models.versions.title")} description={t("models.versions.lead")}>
      {model.hf_gguf ? (
        // Pregunta a Hugging Face si existe cada fichero: puede tardar bastantes segundos.
        <QueryState query={query} loadingLabel={t("models.versions.loading")}>
          {(rows) => <VersionsTable model={model} rows={rows} recommended={recommended} />}
        </QueryState>
      ) : (
        <Callout>
          {t("models.versions.noFile")} <Term k="gguf" />
        </Callout>
      )}
    </Section>
  );
}
