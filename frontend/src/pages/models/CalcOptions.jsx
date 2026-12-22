// «Cómo se calcula»: con qué supuestos sale el veredicto de la lista. Resumen siempre a la vista.
import { useRef } from "react";
import { useI18n } from "../../i18n/index.jsx";
import { CATALOG_ENGINES, CONTEXT_CHOICES, KV_CHOICES, defaultQuantFor, isDefaultCalc, resetCalc } from "../../lib/catalog.js";
import { ENGINES, ENGINE_GROUPS, quantLevel } from "../../lib/domain.js";
import { formatNumber, tokensToWords } from "../../lib/format.js";
import { compressionOfKv } from "../../lib/modelGuide.js";
import { useEngineName } from "../../components/domain.jsx";
import { useEngines } from "../../state/queries.js";
import { Button, Card, Disclosure, Field, Select, Switch, Term } from "../../ui/index.js";

export function CalcOptions({ filters, onChange }) {
  const { t, lang } = useI18n();
  const summaryRef = useRef(null);
  const { data: engines } = useEngines();
  const engineName = useEngineName();
  const { engine, quant, kvCache, contextLen, experts } = filters;
  const isLlama = engine === "llamacpp";
  const quantsOf = (id) => engines?.find((e) => e.meta.id === id)?.meta.quants ?? [];
  const quants = quantsOf(engine);

  const quantLabel = (q) =>
    q === "none" ? t("domain.quant.original") : `${q} · ${t(`domain.quant.${quantLevel(q)}`)}`;
  const contextLabel = (n) =>
    t("models.calc.contextOption", { tokens: formatNumber(n, lang), words: formatNumber(tokensToWords(n), lang) });
  const contexts = [...new Set([...CONTEXT_CHOICES, contextLen])].sort((a, b) => a - b);

  // Ollama trae cada modelo en una versión fija: no se elige.
  const summary = [
    engineName(engine),
    quants.length > 0 && quantLabel(quant),
    t("models.calc.summaryContext", { tokens: formatNumber(contextLen, lang) }),
    isLlama && t("models.calc.summaryKv", { level: t(`models.preset.name.${compressionOfKv(kvCache)}`).toLowerCase() }),
    isLlama && !experts && t("models.calc.summaryNoExperts"),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Card className="flex flex-col gap-2 !py-3">
      <Disclosure title={t("models.calc.title")}>
        <p className="mb-4 max-w-prose text-muted">{t("models.calc.lead")}</p>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label={t("models.calc.engine")} term="engine" help={t(`domain.engine.desc.${engine}`)}>
            <Select
              value={engine}
              onChange={(next) => onChange({ engine: next, quant: defaultQuantFor(quantsOf(next)) })}
              options={ENGINE_GROUPS.map((group) => ({
                group: t(`domain.engine.group.${group}`),
                options: CATALOG_ENGINES.filter((id) => ENGINES[id].group === group).map((id) => ({
                  value: id,
                  label: engineName(id),
                })),
              })).filter((g) => g.options.length)}
            />
          </Field>
          {quants.length > 0 ? (
            <Field label={t("models.calc.quant")} term="quant" help={!isLlama && t("models.calc.quantDocker")}>
              <Select
                value={quant}
                onChange={(next) => onChange({ quant: next })}
                options={quants.map((q) => ({ value: q, label: quantLabel(q) }))}
              />
            </Field>
          ) : (
            engine === "ollama" && <p className="self-center text-sm text-muted">{t("models.calc.ollamaQuant")}</p>
          )}
          <Field label={t("models.calc.context")} term="context">
            <Select
              value={contextLen}
              onChange={(next) => onChange({ contextLen: Number(next) })}
              options={contexts.map((n) => ({ value: n, label: contextLabel(n) }))}
            />
          </Field>
          {isLlama && (
            <Field label={t("models.calc.kv")} term="kv">
              <Select
                value={kvCache}
                onChange={(next) => onChange({ kvCache: next })}
                options={KV_CHOICES.map((kv) => ({ value: kv, label: t(`models.preset.name.${compressionOfKv(kv)}`) }))}
              />
            </Field>
          )}
          {isLlama && (
            <div className="sm:col-span-2">
              <Switch
                checked={experts}
                onChange={(next) => onChange({ experts: next })}
                label={t("models.calc.experts")}
                help={t("models.calc.expertsHelp")}
              />
              <Term k="moe" className="ml-14 mt-1 text-sm text-muted">
                {t("models.calc.whatIsMoe")}
              </Term>
            </div>
          )}
        </div>
      </Disclosure>
      <div className="flex flex-wrap items-center justify-between gap-3 pb-1 pl-[26px]">
        <p ref={summaryRef} tabIndex={-1} className="text-sm text-muted">
          {summary}
        </p>
        {!isDefaultCalc(filters) && (
          <Button
            size="sm"
            onClick={() => {
              onChange(resetCalc(filters));
              // El botón desaparece: el foco pasa a lo que acaba de cambiar.
              summaryRef.current?.focus();
            }}
          >
            {t("models.calc.reset")}
          </Button>
        )}
      </div>
    </Card>
  );
}
