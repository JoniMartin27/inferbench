// Todo lo que se puede ajustar y nadie está obligado a tocar.
import { useI18n, useT } from "../../i18n/index.jsx";
import { EngineOptions } from "../../components/EngineOptions.jsx";
import { useEngineName } from "../../components/domain.jsx";
import { COMPRESSIONS, isComparing } from "../../lib/benchmarkConfig.js";
import { ENGINES, isCloud } from "../../lib/domain.js";
import { engineOptions } from "../../lib/engineOptions.js";
import { formatGb, formatNumber, tokensToWords } from "../../lib/format.js";
import { samplingError, touchedOptions } from "../../lib/measureForm.js";
import { useCompat } from "../../state/queries.js";
import {
  Checkbox,
  Disclosure,
  Facts,
  Field,
  FieldGroup,
  NumberInput,
  RadioCards,
  Select,
  TextInput,
  TextLink,
} from "../../ui/index.js";
import { EngineChoice } from "./EngineChoice.jsx";

function Block({ title, description, children }) {
  return (
    <section aria-label={title} className="flex flex-col gap-4 border-t border-line pt-6 first:border-0 first:pt-0">
      <div className="max-w-prose">
        <h3 className="text-lg font-semibold">{title}</h3>
        {description && <p className="mt-1 text-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}

// Cuánta memoria pide la configuración elegida.
function MemoryEstimate({ measure }) {
  const { t, lang } = useI18n();
  const { form, model, versioned, resolved, kvCache, contextLen } = measure;
  const { data } = useCompat(
    { engine: form.engine, quant: resolved.quant, kvCache, contextLen },
    { enabled: versioned && !!resolved.quant },
  );
  const row = versioned && data?.find((r) => r.model.id === model.id);
  if (!row) return null;
  const tokens = (n) => t("measure.memory.tokens", { n: formatNumber(n, lang), words: formatNumber(tokensToWords(n), lang) });
  return (
    <div>
      <p className="font-semibold">{t("measure.memory.title")}</p>
      <Facts
        className="mt-1 sm:!grid-cols-1"
        items={[
          { label: t("measure.memory.total", { n: formatNumber(contextLen, lang) }), value: formatGb(row.estimated_total_gb, lang) },
          { label: t("measure.memory.perThousand"), value: `${formatNumber((row.kv_per_token_kb * 1000) / 1024, lang)} MB` },
          { label: t("measure.memory.max"), value: tokens(row.max_context) },
        ]}
      />
    </div>
  );
}

function Compression({ measure }) {
  const t = useT();
  const { form, patch } = measure;
  return (
    <Block title={t("glossary.kv.name")} description={t("measure.kv.lead")}>
      <FieldGroup label={t("glossary.kv.name")} hideLabel>
        <RadioCards
          label={t("glossary.kv.name")}
          value={form.compression}
          onChange={(compression) => patch({ compression })}
          options={COMPRESSIONS.map((id) => ({
            value: id,
            label: t(`measure.kv.${id}.label`),
            help: t(`measure.kv.${id}.help`),
          }))}
        />
      </FieldGroup>
      <MemoryEstimate measure={measure} />
    </Block>
  );
}

function Sampling({ measure }) {
  const t = useT();
  const { form, patch } = measure;
  const field = (key, max, term) => (
    <Field
      label={t(`measure.sampling.${key}.label`)}
      help={t(`measure.sampling.${key}.help`)}
      term={term}
      error={samplingError(key, form.sampling[key]) && t("measure.sampling.error", { max })}
    >
      <NumberInput
        min={0}
        max={max}
        step={0.05}
        value={form.sampling[key]}
        onChange={(value) => patch({ sampling: { ...form.sampling, [key]: value } })}
      />
    </Field>
  );
  return (
    <Block title={t("measure.sampling.title")}>
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
        {field("temperature", 2, "temperature")}
        {field("top_p", 1)}
      </div>
    </Block>
  );
}

function Judge({ measure }) {
  const t = useT();
  const engineName = useEngineName();
  const { form, patch, keys } = measure;
  const { judge } = form;
  const set = (changes) => patch({ judge: { ...judge, ...changes } });
  const providers = Object.keys(ENGINES).filter(isCloud);
  return (
    <Block title={t("measure.judge.title")} description={t("measure.judge.lead")}>
      <FieldGroup label={t("measure.judge.title")} hideLabel>
        <RadioCards
          label={t("measure.judge.title")}
          value={judge.mode}
          onChange={(mode) => set({ mode })}
          options={["heuristic", "self", "api"].map((mode) => ({
            value: mode,
            label: t(`measure.judge.${mode}.label`),
            help: t(`measure.judge.${mode}.help`),
          }))}
        />
      </FieldGroup>
      {judge.mode === "api" && (
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          <Field label={t("measure.judge.provider")}>
            <Select
              value={judge.engine}
              onChange={(engine) => set({ engine })}
              options={providers.map((id) => ({ value: id, label: engineName(id) }))}
            />
          </Field>
          <Field
            label={t("measure.judge.model")}
            help={t("measure.model.cloudHelp", { example: ENGINES[judge.engine]?.modelExample })}
          >
            <TextInput mono value={judge.model} onChange={(model) => set({ model })} />
          </Field>
          {keys && !keys[judge.engine] && (
            <p className="text-muted sm:col-span-2">
              {t("measure.judge.noKey", { engine: engineName(judge.engine) })}{" "}
              <TextLink to="/settings/keys">{t("measure.engine.manageKeys")}</TextLink>
            </p>
          )}
        </div>
      )}
    </Block>
  );
}

export function AdvancedSettings({ measure }) {
  const t = useT();
  const { form, patch, engine, cloud } = measure;
  const comparing = isComparing(form);
  const touched = touchedOptions(form);
  const hasKv = !!ENGINES[form.engine].kv;
  const summary = [
    engine?.meta.name ?? form.engine,
    hasKv && t("measure.advanced.kv", { level: t(`measure.kv.${form.compression}.label`).toLowerCase() }),
    touched ? t("measure.advanced.touched", { n: touched }) : t("measure.advanced.auto"),
  ];
  return (
    <Disclosure title={t("common.advanced")} summary={summary.filter(Boolean).join(" · ")} className="border-t border-line pt-4">
      <div className="flex flex-col gap-8">
        <Block title={t("glossary.engine.name")} description={t("measure.engine.lead")}>
          <EngineChoice measure={measure} />
        </Block>
        {hasKv && <Compression measure={measure} />}
        {!cloud && (
          <Block title={t("measure.options.title")} description={t("measure.options.lead")}>
            {engineOptions(form.engine, "benchmark").length ? (
              <EngineOptions
                engineId={form.engine}
                where="benchmark"
                values={form.options}
                onChange={(options) => patch({ options })}
              />
            ) : (
              <p className="text-muted">{t("measure.options.none", { engine: engine?.meta.name ?? form.engine })}</p>
            )}
          </Block>
        )}
        <Sampling measure={measure} />
        <Judge measure={measure} />
        <Block title={t("measure.after.title")}>
          {!cloud && (
            <Checkbox
              checked={form.keepAlive && !comparing}
              onChange={(keepAlive) => patch({ keepAlive })}
              disabled={comparing}
              label={t("measure.after.keepAlive")}
              help={t(comparing ? "measure.after.keepAliveComparing" : "measure.after.keepAliveHelp")}
            />
          )}
          <Field optional label={t("measure.after.notes")} help={t("measure.after.notesHelp")}>
            <TextInput value={form.notes} onChange={(notes) => patch({ notes })} />
          </Field>
        </Block>
      </div>
    </Disclosure>
  );
}
