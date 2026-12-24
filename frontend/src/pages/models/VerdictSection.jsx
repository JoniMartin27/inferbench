// La respuesta de la ficha: ¿funciona aquí?, cuánta memoria pide y, si no va bien, qué otro elegir.
import { Link } from "react-router";
import { ModelUses, Verdict } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { DEFAULT_COMPAT, VERDICTS, modelUses, verdictOf, verdictRank } from "../../lib/domain.js";
import { formatGb, formatNumber, formatParams } from "../../lib/format.js";
import { alternativesTo, gpuCount, gpuMemory, totalMemory } from "../../lib/modelGuide.js";
import { useHardware } from "../../state/queries.js";
import { Card, Meta, QueryState, Section, Term, cx } from "../../ui/index.js";

// Lo que pide el modelo frente a la memoria de la gráfica. El dibujo repite lo que dice el texto.
function MemoryNeed({ need, hardware }) {
  const { t, lang } = useI18n();
  const total = gpuMemory(hardware);
  const count = gpuCount(hardware);
  const vram = hardware.usable_vram_gb ?? total; // sin lo que se queda la pantalla
  if (!total) return <p>{t("models.verdict.noGpu", { need: formatGb(need, lang), ram: formatGb(hardware.ram_gb, lang) })}</p>;
  const scale = Math.max(need, vram) * 1.05;
  const fits = need <= vram;
  return (
    <div className="flex flex-col gap-2">
      <div aria-hidden className="relative h-3 overflow-hidden rounded-full bg-surface-2 ring-1 ring-inset ring-control">
        <div
          className={cx("h-full", fits ? "bg-ok" : "bg-warn")}
          style={{ width: `${(need / scale) * 100}%` }}
        />
        <div className="absolute inset-y-0 w-0.5 bg-fg" style={{ left: `${(vram / scale) * 100}%` }} />
      </div>
      <p>
        {t("models.verdict.needs", { need: formatGb(need, lang) })}{" "}
        {t(`models.verdict.${count > 1 ? "hasMany" : vram < total ? "hasUsable" : "has"}`, {
          count,
          vram: formatGb(total, lang),
          usable: formatGb(vram, lang),
        })}
        .
      </p>
    </div>
  );
}

function Alternatives({ model, rows }) {
  const { t, lang } = useI18n();
  const found = alternativesTo(model, rows);
  if (!found.length) return null;
  return (
    <div>
      <h3 className="font-semibold">{t("models.verdict.alternatives")}</h3>
      <ul className="mt-2 flex flex-col gap-2">
        {found.map(({ model: m }) => (
          <li key={m.id} className="flex flex-wrap items-baseline gap-x-3">
            <Link
              to={`/models/m/${encodeURIComponent(m.id)}`}
              className="font-semibold text-accent-text underline underline-offset-4 hover:no-underline"
            >
              {m.name}
            </Link>
            <Meta className="text-sm">
              {formatParams(m.params_b, lang)}
              {modelUses(m).length > 0 && <ModelUses model={m} />}
            </Meta>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function VerdictSection({ model, row, query, plan }) {
  const { t, lang } = useI18n();
  const { data: hardware } = useHardware();
  return (
    <Section title={t("models.verdict.title")}>
      <QueryState query={{ ...query, data: row }}>
        {() => {
          const status = verdictOf(row.status);
          const total = totalMemory(hardware);
          const improves = plan && verdictRank(plan.status) < verdictRank(status);
          return (
            <Card className="grid gap-x-12 gap-y-6 md:grid-cols-2">
              <div className="flex flex-col gap-3">
                <Verdict status={status} explain={status !== "nofile"} />
                {status === "nofile" && (
                  <p className="text-muted">
                    {t("models.verdict.noFile")} <Term k="gguf" />
                  </p>
                )}
                {improves && <p>{t("models.verdict.improves", { label: t(`domain.verdict.label.${plan.status}`).toLowerCase() })}</p>}
                <p className="text-sm text-muted">
                  {t("models.verdict.basis", {
                    quant: row.quant ?? DEFAULT_COMPAT.quant,
                    tokens: formatNumber(DEFAULT_COMPAT.contextLen, lang),
                  })}
                </p>
              </div>
              <div className="flex flex-col gap-6">
                {hardware && <MemoryNeed need={row.totalGb} hardware={hardware} />}
                {status === "fail" && total && (
                  <p>{t("models.verdict.short", { total: formatGb(total, lang), missing: formatGb(row.totalGb - total, lang) })}</p>
                )}
                {VERDICTS[status]?.tone !== "ok" && query.data && <Alternatives model={model} rows={query.data} />}
              </div>
            </Card>
          );
        }}
      </QueryState>
    </Section>
  );
}
