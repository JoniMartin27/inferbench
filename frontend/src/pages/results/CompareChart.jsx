// Una medida, pregunta a pregunta, con una barra por prueba. Barras horizontales: los nombres de
// las preguntas son frases y en vertical no caben. La cifra va al final de cada barra, así que
// la gráfica se lee sin pasar el ratón; el margen está en la tabla.
import { PromptName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { METRICS, chartRows } from "../../lib/compareRuns.js";
import { NO_DATA, formatGb, formatMs, formatNumber, formatSpeed } from "../../lib/format.js";
import { Card, DataTable, Disclosure, Term } from "../../ui/index.js";
import "../../styles/charts.css";

export const FORMAT = {
  speed: formatSpeed,
  score: (v, lang) => formatNumber(v, lang),
  vram: formatGb,
  ttft: formatMs,
};

// Muestra de color de una prueba. Sin hueco en las gráficas, solo el contorno.
export function Swatch({ slot }) {
  return (
    <span
      aria-hidden
      className="chart-mark inline-block h-3 w-3 shrink-0 rounded-sm border border-control"
      style={slot === undefined ? undefined : { background: `var(--chart-${slot + 1})`, borderColor: "transparent" }}
    />
  );
}

export function CompareChart({ metric, summaries, labels, slots }) {
  const { t, lang } = useI18n();
  const format = (v) => FORMAT[metric](v, lang);
  const rows = chartRows(summaries, metric);
  const drawn = rows
    .map((row) => ({ ...row, values: row.values.filter((v) => slots[v.id] !== undefined && v.value != null) }))
    .filter((row) => row.values.length);
  const top = metric === "score" ? 100 : Math.max(...drawn.flatMap((r) => r.values.map((v) => v.value)));
  const name = t(`results.compare.metric.${metric}`);

  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <div>
        <h3 className="text-lg font-semibold">
          <Term k={metric}>{name}</Term>
        </h3>
        <p className="text-sm text-muted">{t(`results.compare.${METRICS[metric].better === "high" ? "higher" : "lower"}`)}</p>
      </div>
      {rows.length === 0 ? (
        <p className="text-muted">{t("results.compare.noChart")}</p>
      ) : (
        <>
          {/* La versión para lector de pantalla es la tabla de debajo. */}
          <div aria-hidden className="flex flex-col gap-4">
            {drawn.map((row) => (
              <div key={row.prompt}>
                <p className="mb-1 text-sm">
                  <PromptName id={row.prompt} />
                </p>
                <div className="flex flex-col gap-0.5 border-l border-control">
                  {row.values.map(({ id, value }) => (
                    <div key={id} className="group flex h-[18px] items-center gap-2 pr-16">
                      <span
                        className="chart-mark h-3 shrink-0 rounded-r transition-[filter] group-hover:brightness-110"
                        style={{
                          width: `${top ? (100 * value) / top : 0}%`,
                          background: `var(--chart-${slots[id] + 1})`,
                        }}
                      />
                      <span className="-mr-16 whitespace-nowrap text-sm tabular text-muted group-hover:text-fg">
                        {format(value)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <Disclosure title={t("results.compare.asTable")} className="mt-auto">
            <DataTable
              caption={name}
              rows={rows}
              rowKey={(r) => r.prompt}
              columns={[
                { key: "prompt", header: t("results.run.question"), rowHeader: true, render: (r) => <PromptName id={r.prompt} /> },
                ...summaries.map((s, i) => ({
                  key: s.id,
                  header: labels[s.id],
                  align: "right",
                  className: "whitespace-nowrap",
                  render: (r) => {
                    const { value, margin } = r.values[i];
                    if (value == null) return NO_DATA;
                    return (
                      <>
                        {format(value)}
                        {margin != null && <span className="text-muted"> ±{formatNumber(margin, lang, margin < 10 ? 1 : 0)}</span>}
                      </>
                    );
                  },
                })),
              ]}
            />
          </Disclosure>
        </>
      )}
    </Card>
  );
}
