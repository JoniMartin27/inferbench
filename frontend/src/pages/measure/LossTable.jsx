// Resultado de un modelo: la conclusión, cuánto se nota cada versión y, si se pide, las medidas
// técnicas.
import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../i18n/index.jsx";
import { Damage, QuantName } from "../../components/domain.jsx";
import { comparedCount, lightestSafe, versionSizeGb } from "../../lib/compressionLoss.js";
import { humanizeError } from "../../lib/errors.js";
import { NO_DATA, formatGb, formatNumber, formatPercent } from "../../lib/format.js";
import { Badge, Button, DataTable, Meta } from "../../ui/index.js";

export function LossTable({ result }) {
  const { t, lang } = useI18n();
  const [full, setFull] = useState(false);
  const { modelo, referencia, medidas, corpus, ctx, chunks_pedidos: chunks, files } = result;
  const safe = lightestSafe(medidas);
  const seconds = medidas.reduce((sum, m) => sum + (m.segundos || 0), 0);
  const num = (v, decimals) => formatNumber(v, lang, decimals);

  const columns = [
    {
      key: "quant",
      header: t("measure.table.version"),
      rowHeader: true,
      render: (m) => (
        <span className="flex flex-wrap items-center gap-2">
          <QuantName quant={m.quant} />
          {m.es_referencia && <Badge>{t("compression.table.reference")}</Badge>}
        </span>
      ),
    },
    {
      key: "damage",
      header: t("compression.table.damage"),
      render: (m) => {
        if (m.error) return <span className="text-bad">{humanizeError(m.error, t)}</span>;
        return m.es_referencia ? <span className="text-muted">{t("compression.table.referenceNote")}</span> : <Damage sameTop={m.same_top_pct} />;
      },
    },
    {
      key: "same",
      header: t("compression.table.same"),
      term: "sameTop",
      align: "right",
      render: (m) => (m.es_referencia ? NO_DATA : formatPercent(m.same_top_pct, lang, 1)),
    },
    {
      key: "size",
      header: t("compression.table.size"),
      align: "right",
      render: (m) => formatGb(versionSizeGb(modelo, m.quant, files), lang),
    },
    ...(full
      ? [
          { key: "ppl", header: t("glossary.perplexity.name"), term: "perplexity", align: "right", render: (m) => num(m.ppl, 2) },
          {
            key: "ratio",
            header: t("compression.table.ratio"),
            align: "right",
            render: (m) => (m.ppl_ratio == null ? NO_DATA : `${m.ppl_ratio >= 1 ? "+" : ""}${formatPercent((m.ppl_ratio - 1) * 100, lang, 1)}`),
          },
          { key: "kld", header: t("glossary.kld.name"), term: "kld", align: "right", render: (m) => num(m.kld_media, 3) },
          { key: "kld99", header: t("compression.table.kld99"), align: "right", render: (m) => num(m.kld_p99, 3) },
          { key: "time", header: t("compression.table.time"), align: "right", render: (m) => (m.segundos ? `${num(m.segundos)} s` : NO_DATA) },
        ]
      : []),
  ];

  return (
    <div className="flex flex-col gap-3">
      <p className="max-w-prose font-semibold">
        {safe
          ? t("compression.conclusion.safe", { quant: safe.quant, reference: referencia })
          : comparedCount(medidas)
            ? t("compression.conclusion.allNoticeable", { reference: referencia })
            : t("compression.conclusion.unknown")}
      </p>
      <DataTable caption={t("compression.table.caption", { model: modelo })} columns={columns} rows={medidas} rowKey={(m) => m.quant} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button size="sm" variant="ghost" className="-ml-3" icon={full ? ChevronUp : ChevronDown} aria-expanded={full} onClick={() => setFull((v) => !v)}>
          {t(full ? "measure.table.less" : "common.technicalDetail")}
        </Button>
        {full && (
          <Meta className="text-sm">
            {t(corpus === "quality_corpus.txt" ? "compression.meta.corpus" : "compression.meta.otherCorpus", { name: corpus })}
            {chunks ? t("compression.meta.chunks", { n: chunks }) : t("compression.meta.wholeText")}
            {ctx && t("compression.meta.ctx", { n: num(ctx) })}
            {seconds > 0 && t("compression.meta.time", { n: Math.max(1, Math.round(seconds / 60)) })}
          </Meta>
        )}
      </div>
    </div>
  );
}
