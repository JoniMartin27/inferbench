// Hasta dónde llega el equipo según cuánto se comprima la memoria de conversación.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { QuantName, Verdict } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { NO_DATA, formatGb, formatNumber, formatParams, tokensToWords } from "../../lib/format.js";
import { CONTEXT_LIMITS, CONTEXT_PRESETS, biggestOf, contextCap, isImageEntry, measureLink } from "../../lib/modelGuide.js";
import { useByCompression, useModels } from "../../state/queries.js";
import { useDraft } from "../../state/prefs.jsx";
import { Button, Card, Field, FieldGroup, Meta, NumberInput, QueryState, Section, Segmented, Term } from "../../ui/index.js";
import { ModelsFrame } from "./ModelsFrame.jsx";

const linkTo = (id) => `/models/m/${encodeURIComponent(id)}`;
const linkClass = "font-semibold text-accent-text underline underline-offset-4 hover:no-underline";

const valid = (text) => {
  const n = Number(text);
  return Number.isInteger(n) && n >= CONTEXT_LIMITS.min && n <= CONTEXT_LIMITS.max;
};

function ContextChooser({ text, onChange }) {
  const { t, lang } = useI18n();
  const preset = CONTEXT_PRESETS.find((p) => String(p.tokens) === text);
  const { min, max } = CONTEXT_LIMITS;
  return (
    <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
      <FieldGroup label={t("models.strongest.length")} term="context">
        <Segmented
          label={t("models.strongest.length")}
          value={preset?.id ?? ""}
          onChange={(id) => onChange(String(CONTEXT_PRESETS.find((p) => p.id === id).tokens))}
          options={CONTEXT_PRESETS.map((p) => ({ value: p.id, label: t(`models.strongest.context.${p.id}`) }))}
        />
      </FieldGroup>
      <Field
        className="w-56"
        label={t("models.strongest.exact")}
        help={valid(text) ? t("models.strongest.words", { words: formatNumber(tokensToWords(Number(text)), lang) }) : undefined}
        error={
          valid(text)
            ? null
            : t("models.strongest.range", { min: formatNumber(min, lang), max: formatNumber(max, lang) })
        }
      >
        <NumberInput value={text} min={min} max={max} step={512} onChange={onChange} />
      </Field>
    </div>
  );
}

// La conclusión, antes que la tabla.
function Headline({ rows, models, context }) {
  const { t } = useI18n();
  const parts = [
    ["fast", biggestOf(rows, "top_full_gpu", models)],
    ["any", biggestOf(rows, "top_runnable", models)],
  ];
  return (
    <Card className="grid gap-x-10 gap-y-6 md:grid-cols-2">
      {parts.map(([key, top]) => (
        <div key={key}>
          <h3 className="text-muted">{t(`models.strongest.${key}`)}</h3>
          {top ? (
            <>
              <p className="mt-1 text-2xl font-semibold">
                <Link to={linkTo(top.entry.id)} className="underline decoration-control underline-offset-4 hover:decoration-accent">
                  {top.entry.name}
                </Link>
              </p>
              <p className="mt-1 text-muted">
                {top.preset === "quality"
                  ? t("models.strongest.noCompression")
                  : t("models.strongest.enough", { level: t(`models.preset.name.${top.preset}`) })}
              </p>
              <div className="mt-3">
                <Verdict status={top.entry.status} explain />
              </div>
              <Button className="mt-4" to={measureLink({ model: top.entry.id, quant: top.entry.quant, compression: top.preset, context })}>
                {t("common.measure")}
                <span className="sr-only">: {top.entry.name}</span>
              </Button>
            </>
          ) : (
            <p className="mt-1">{t("models.strongest.nothing")}</p>
          )}
        </div>
      ))}
    </Card>
  );
}

function Candidate({ label, entry, preset, models, context, showStatus }) {
  const { t, lang } = useI18n();
  const cap = contextCap(entry, models);
  const image = isImageEntry(entry, models);
  return (
    <div className="min-w-0">
      <p className="text-sm text-muted">{label}</p>
      {!entry && <p>{NO_DATA}</p>}
      {image && <p className="text-sm">{t("models.strongest.image", { model: entry.name })}</p>}
      {entry && !image && (
        <div className="flex flex-col items-start gap-1.5">
          <Link to={linkTo(entry.id)} className={linkClass}>
            {entry.name}
          </Link>
          <Meta className="text-sm">
            {formatParams(entry.params_b, lang)}
            <QuantName quant={entry.quant} />
          </Meta>
          <p className="text-sm text-muted">
            {t("models.strongest.sizes", { model: formatGb(entry.model_size_gb, lang), chat: formatGb(entry.kv_gb, lang) })}
          </p>
          {showStatus && <Verdict status={entry.status} />}
          {cap && <p className="text-sm text-warn">{t("models.strongest.cap", { tokens: formatNumber(cap, lang) })}</p>}
          <Button size="sm" className="mt-1" to={measureLink({ model: entry.id, quant: entry.quant, compression: preset, context })}>
            {t("models.versions.measure")}
            <span className="sr-only">
              {" "}
              {entry.name}, {t(`models.preset.name.${preset}`)}
            </span>
          </Button>
        </div>
      )}
    </div>
  );
}

function Levels({ rows, models, context }) {
  const { t } = useI18n();
  return (
    <Card as="ol" padded={false}>
      {rows.map((row) => (
        <li key={row.preset} className="grid gap-x-8 gap-y-4 border-b border-line px-5 py-5 last:border-0 md:grid-cols-3">
          <div>
            <h3 className="font-semibold">{t(`models.preset.name.${row.preset}`)}</h3>
            <p className="mt-1 text-sm text-muted">{t(`models.preset.desc.${row.preset}`)}</p>
          </div>
          <Candidate label={t("models.strongest.fast")} entry={row.top_full_gpu} preset={row.preset} models={models} context={context} />
          <Candidate label={t("models.strongest.any")} entry={row.top_runnable} preset={row.preset} models={models} context={context} showStatus />
        </li>
      ))}
    </Card>
  );
}

export default function StrongestPage() {
  const { t } = useI18n();
  const [text, setText] = useDraft("strongest-context", "8192");
  // Se calcula al dejar de escribir, y solo con un número que sirva.
  const [contextLen, setContextLen] = useState(() => (valid(text) ? Number(text) : 8192));
  useEffect(() => {
    if (!valid(text)) return undefined;
    const id = setTimeout(() => setContextLen(Number(text)), 300);
    return () => clearTimeout(id);
  }, [text]);
  const query = useByCompression({ engine: "llamacpp", contextLen });
  const { data: models } = useModels();

  return (
    <ModelsFrame>
      <Section title={t("models.strongest.title")} description={t("models.strongest.lead")}>
        <ContextChooser text={text} onChange={setText} />
      </Section>
      <QueryState query={query}>
        {(rows) => (
          <>
            <Section title={t("models.strongest.result")}>
              <Headline rows={rows} models={models} context={contextLen} />
            </Section>
            <Section
              title={t("models.strongest.levels")}
              description={
                <>
                  {t("models.strongest.levelsLead")} <Term k="kv">{t("common.learnMore")}</Term>
                </>
              }
            >
              <Levels rows={rows} models={models} context={contextLen} />
              <p className="max-w-prose text-sm text-muted">{t("models.strongest.floor")}</p>
            </Section>
          </>
        )}
      </QueryState>
    </ModelsFrame>
  );
}
