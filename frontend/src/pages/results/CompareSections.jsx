// Piezas de la comparación: quién gana, la lista de pruebas y en qué se diferencian.
import { Gauge, MemoryStick, Target, Timer, X } from "lucide-react";
import { QuantName, useEngineName, useModelName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { METRICS, METRIC_KEYS, configRows, winner } from "../../lib/compareRuns.js";
import { NO_DATA, formatDateTime, formatNumber } from "../../lib/format.js";
import { Badge, Card, DataTable, IconButton, Meta, TextLink } from "../../ui/index.js";
import { FORMAT, Swatch } from "./CompareChart.jsx";
import { kvText } from "./RunConfig.jsx";

const ICONS = { speed: Gauge, score: Target, vram: MemoryStick, ttft: Timer };
const ORDER = ["speed", "score", "vram", "ttft"];

export function Verdicts({ stats, labels, slots, shared }) {
  const { t, lang } = useI18n();
  const list = new Intl.ListFormat(lang);
  return (
    <Card>
      <ul className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
        {ORDER.map((metric) => {
          const Icon = ICONS[metric];
          const w = winner(metric, stats);
          const format = (v) => (metric === "score" ? `${formatNumber(v, lang)}/100` : FORMAT[metric](v, lang));
          const tie = w && w.tied.length === w.count - 1;
          return (
            <li key={metric} className="flex gap-3">
              <Icon size={20} className="mt-0.5 shrink-0 text-muted" aria-hidden />
              <div className="min-w-0">
                <h3 className="text-sm text-muted">{t(`results.compare.best.${metric}`)}</h3>
                {!w && <p className="text-muted">{t("results.compare.unknown")}</p>}
                {w && (
                  <>
                    <p className="flex items-center gap-2 text-lg font-semibold">
                      {!tie && <Swatch slot={slots[w.id]} />}
                      <span className="min-w-0 break-words">{tie ? t("results.compare.allTied") : labels[w.id]}</span>
                    </p>
                    <p className="text-muted">
                      {t("results.compare.against", { value: format(w.value), other: format(w.last.value) })}
                    </p>
                    {w.tied.length > 0 && (
                      <p className="mt-0.5 text-sm">
                        {tie
                          ? t("results.compare.tiedAll")
                          : t("results.compare.tied", { list: list.format(w.tied.map((id) => labels[id])) })}
                      </p>
                    )}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mt-5 border-t border-line pt-4 text-sm text-muted">{t("results.compare.basis", { n: shared.length })}</p>
    </Card>
  );
}

// Hace de leyenda de las gráficas. stats: medias sobre las preguntas comunes.
export function ComparedRuns({ summaries, stats, labels, slots, onRemove }) {
  const { t, lang } = useI18n();
  const modelName = useModelName();
  const engineName = useEngineName();
  const cell = (metric) => ({
    key: metric,
    header: t(`results.compare.metric.${metric}`),
    align: "right",
    descFirst: METRICS[metric].better === "high",
    sort: (s) => stats[s.id]?.[metric] ?? null,
    className: "whitespace-nowrap",
    render: (s) => {
      const value = stats[s.id]?.[metric];
      const margin = stats[s.id]?.[METRICS[metric].margin];
      if (value == null) return NO_DATA;
      return (
        <>
          {FORMAT[metric](value, lang)}
          {margin != null && <span className="text-sm text-muted"> ±{formatNumber(margin, lang, margin < 10 ? 1 : 0)}</span>}
        </>
      );
    },
  });
  return (
    <DataTable
      caption={t("results.compare.testsTable")}
      rows={summaries}
      rowKey={(s) => s.id}
      columns={[
        {
          key: "name",
          header: t("results.compare.test"),
          rowHeader: true,
          className: "min-w-52",
          render: (s) => (
            <span className="flex items-start gap-3">
              <span className="mt-1.5 flex">
                <Swatch slot={slots[s.id]} />
              </span>
              <span className="min-w-0">
                <TextLink to={`/results/${s.id}`} className="!text-fg !decoration-control hover:!decoration-accent">
                  {labels[s.id]}
                </TextLink>
                <br />
                <Meta className="text-sm">
                  {labels[s.id].includes(modelName(s.model)) ? null : modelName(s.model)}
                  {engineName(s.engine)}
                  {formatDateTime(s.ts, lang)}
                </Meta>
              </span>
            </span>
          ),
        },
        ...METRIC_KEYS.map(cell),
        {
          key: "remove",
          header: <span className="sr-only">{t("common.clear")}</span>,
          align: "right",
          render: (s) => (
            <IconButton size="sm" icon={X} label={t("results.compare.remove", { name: labels[s.id] })} onClick={() => onRemove(s.id)} />
          ),
        },
      ]}
    />
  );
}

export function ConfigDiff({ summaries, labels }) {
  const { t, lang } = useI18n();
  const modelName = useModelName();
  const engineName = useEngineName();
  const rows = configRows(summaries);
  const render = {
    model: (v) => modelName(v),
    quant: (v) => <QuantName quant={v} />,
    engine: (v) => engineName(v),
    kv: (v) => kvText(v, t),
    nkvo: (v) => t(v ? "common.yes" : "common.no"),
    context: (v) => t("results.config.tokens", { n: formatNumber(Number(v), lang) }),
    ngl: (v) => (v >= 999 ? t("results.config.allLayers") : v),
    temperature: (v) => formatNumber(v, lang, 2),
    topP: (v) => formatNumber(v, lang, 2),
  };
  return (
    <>
      {!rows.some((r) => r.differs) && <p className="text-muted">{t("results.compare.sameConfig")}</p>}
      <DataTable
        caption={t("results.compare.configTable")}
        rows={rows}
        rowKey={(r) => r.key}
        rowClass={(r) => (r.differs ? "bg-accent-soft" : "text-muted")}
        columns={[
          {
            key: "setting",
            header: t("results.compare.setting"),
            rowHeader: true,
            render: (r) => (
              <span className="flex items-center justify-between gap-3">
                {t(`results.config.${r.key}`)}
                {r.differs && <Badge tone="accent">{t("results.compare.changes")}</Badge>}
              </span>
            ),
          },
          ...summaries.map((s) => ({
            key: s.id,
            header: labels[s.id],
            render: (r) => {
              const v = r.values[s.id];
              if (v == null) return NO_DATA;
              return render[r.key]?.(v) ?? v;
            },
          })),
        ]}
      />
    </>
  );
}
