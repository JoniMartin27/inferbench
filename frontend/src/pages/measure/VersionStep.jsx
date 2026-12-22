// Decisión 2: qué versión comprimida, o varias para compararlas.
import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { useI18n, useT } from "../../i18n/index.jsx";
import { QuantName, Verdict } from "../../components/domain.jsx";
import { canCompareVersions, isComparing } from "../../lib/benchmarkConfig.js";
import { canRunStatus } from "../../lib/domain.js";
import { formatGb } from "../../lib/format.js";
import { defaultComparison, isOnDisk, shortVersionList, sortVersions } from "../../lib/measureForm.js";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  ErrorState,
  FieldGroup,
  Loading,
  RadioCards,
  Section,
  Segmented,
  Term,
} from "../../ui/index.js";

function useVersionText(measure) {
  const { t, lang } = useI18n();
  const { model, files, form, recommended } = measure;
  return {
    help: ({ quant, status, size_gb: size }) => {
      if (!canRunStatus(status)) return t(`domain.verdict.desc.${status}`);
      // Solo llama.cpp usa la carpeta de modelos de InferBench.
      const here = form.engine === "llamacpp" && isOnDisk(model, quant, files);
      return [t("measure.version.size", { size: formatGb(size, lang) }), here && t("measure.version.onDisk")]
        .filter(Boolean)
        .join(" · ");
    },
    meta: ({ quant, status }) => (
      <>
        <Verdict status={status} />
        {quant === recommended && <Badge tone="accent">{t("measure.version.recommended")}</Badge>}
      </>
    ),
  };
}

function OneVersion({ measure, rows }) {
  const t = useT();
  const { patch, resolved } = measure;
  const text = useVersionText(measure);
  return (
    <FieldGroup label={t("measure.version.one")} hideLabel>
      <RadioCards
        label={t("measure.version.one")}
        value={resolved.quant}
        onChange={(quant) => patch({ quant, quantPicked: true })}
        options={rows.map((q) => ({
          value: q.quant,
          label: <QuantName quant={q.quant} />,
          help: text.help(q),
          meta: text.meta(q),
          disabled: !canRunStatus(q.status),
        }))}
      />
    </FieldGroup>
  );
}

function SeveralVersions({ measure, rows }) {
  const t = useT();
  const { patch, resolved } = measure;
  const text = useVersionText(measure);
  const chosen = resolved.compareQuants;
  const toggle = (quant, on) => patch({ compareQuants: on ? [...chosen, quant] : chosen.filter((q) => q !== quant) });
  return (
    <FieldGroup label={t("measure.version.several")} help={t("measure.version.severalHelp")}>
      <Card className="flex flex-col gap-4">
        {rows.map((q) => (
          <Checkbox
            key={q.quant}
            checked={chosen.includes(q.quant)}
            onChange={(on) => toggle(q.quant, on)}
            label={<QuantName quant={q.quant} />}
            help={text.help(q)}
            meta={text.meta(q)}
            disabled={!canRunStatus(q.status)}
          />
        ))}
      </Card>
    </FieldGroup>
  );
}

function Versions({ measure }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const { form, patch, resolved, quants, recommended, checking, quantsError, retryQuants } = measure;
  if (!quants || checking) {
    if (quantsError && !quants) return <ErrorState error={quantsError} onRetry={retryQuants} />;
    return <Loading label={t("measure.version.loading")} />;
  }
  const comparing = isComparing(form);
  const short = shortVersionList(quants, recommended, comparing ? resolved.compareQuants : resolved.quant);
  const rows = all || !short.length ? sortVersions(quants, recommended) : short;
  const hidden = quants.length - short.length;
  return (
    <>
      {canCompareVersions(form) && (
        <Segmented
          label={t("measure.version.mode")}
          value={comparing ? "several" : "one"}
          onChange={(mode) =>
            patch({
              compare: mode === "several",
              ...(mode === "several" && resolved.compareQuants.length < 2
                ? { compareQuants: defaultComparison(quants, resolved.quant) }
                : {}),
            })
          }
          options={[
            { value: "one", label: t("measure.version.one") },
            { value: "several", label: t("measure.version.several") },
          ]}
        />
      )}
      {comparing ? <SeveralVersions measure={measure} rows={rows} /> : <OneVersion measure={measure} rows={rows} />}
      {hidden > 0 && short.length > 0 && (
        <Button size="sm" variant="ghost" className="-ml-3 self-start" icon={all ? ChevronUp : ChevronDown} aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? t("measure.version.less") : t("measure.version.more", { n: hidden })}
        </Button>
      )}
    </>
  );
}

// Por qué aquí no hay nada que elegir.
function fixedReason({ form, cloud, usesFile, model }) {
  if (cloud) return "cloud";
  if (form.engine === "ollama") return "ollama";
  if (usesFile) return "local";
  return model ? "unavailable" : "noModel";
}

export function VersionStep({ measure }) {
  const t = useT();
  const { versioned, usesFile, resolved } = measure;
  return (
    <Section
      title={t("measure.version.title")}
      description={
        <>
          {t("measure.version.lead")} <Term k="quant">{t("common.learnMore")}</Term>
        </>
      }
    >
      {versioned ? (
        <Versions measure={measure} />
      ) : (
        <Card>
          {usesFile && resolved.local.quant && (
            <p className="mb-1">
              <QuantName quant={resolved.local.quant} />
            </p>
          )}
          <p className="max-w-prose text-muted">{t(`measure.version.fixed.${fixedReason(measure)}`)}</p>
        </Card>
      )}
    </Section>
  );
}
