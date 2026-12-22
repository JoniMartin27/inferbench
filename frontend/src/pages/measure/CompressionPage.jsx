// Cuánto cambia un modelo al comprimirlo: se mide contra su mejor versión en disco.
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Layers } from "lucide-react";
import { useI18n, useT } from "../../i18n/index.jsx";
import { humanizeError } from "../../lib/errors.js";
import {
  EMPTY_LOSS_OPTIONS,
  highlightedName,
  lastMinutes,
  lossBody,
  lossModels,
  lossOptionsValid,
} from "../../lib/compressionLoss.js";
import { formatGb } from "../../lib/format.js";
import { useBenchmark } from "../../state/benchmark.jsx";
import { useDraft } from "../../state/prefs.jsx";
import { useQuality } from "../../state/quality.jsx";
import { useLocalModels, useModels, useQualityCandidates, useQualityResults } from "../../state/queries.js";
import { Button, Callout, EmptyState, QueryState, Section, TextLink, useConfirm } from "../../ui/index.js";
import { LossOptions } from "./LossOptions.jsx";
import { LossOutcome, LossProgress } from "./LossProgress.jsx";
import { LossTable } from "./LossTable.jsx";
import { MeasureFrame } from "./MeasureFrame.jsx";
import { useRescueFocus } from "./useRescueFocus.js";

// Un modelo: qué versiones hay en disco, botón de medir y, si está medido, su tabla.
function LossModel({ entry, highlighted, blocked, onMeasure, starting }) {
  const { t, lang } = useI18n();
  const { modelo, quants, referencia, tamano_total_gb: size, result } = entry;
  const heading = useRef(null);
  useEffect(() => {
    if (!highlighted) return;
    heading.current?.scrollIntoView({ block: "center" });
    heading.current?.focus({ preventScroll: true });
  }, [highlighted]);
  return (
    <section aria-label={modelo} className="flex flex-col gap-4 border-t border-line pt-6 first:border-0 first:pt-0">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 max-w-prose flex-1 basis-72">
          <h3 ref={heading} tabIndex={-1} className="break-words text-lg font-semibold">
            {modelo}
          </h3>
          <p className="text-muted">
            {t("compression.onDisk", { n: quants.length, list: quants.join(", "), size: formatGb(size, lang) })}
          </p>
          {!result && <p className="text-muted">{t("compression.notMeasured", { reference: referencia })}</p>}
        </div>
        <Button loading={starting} blocked={blocked} onClick={() => onMeasure(entry)}>
          {t(result ? "compression.measureAgain" : "compression.measure")}
        </Button>
      </div>
      {result && <LossTable result={result} />}
    </section>
  );
}

function NoCandidates() {
  const t = useT();
  return (
    <EmptyState
      icon={Layers}
      title={t("compression.empty.title")}
      action={
        <Button variant="primary" to="/measure">
          {t("compression.empty.action")}
        </Button>
      }
    >
      {t("compression.empty.body")}
    </EmptyState>
  );
}

export default function CompressionPage() {
  const t = useT();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const [wanted, setWanted] = useState(null);
  const [options, setOptions] = useDraft("compression", EMPTY_LOSS_OPTIONS);
  const [starting, setStarting] = useState(null);
  const [error, setError] = useState(null);
  const candidates = useQualityCandidates();
  const results = useQualityResults();
  const { data: catalog } = useModels();
  // Para el tamaño de cada versión.
  const { data: files } = useLocalModels();
  const { job, start } = useQuality();
  const { busy } = useBenchmark();

  useEffect(() => {
    const model = params.get("model");
    if (!model) return;
    setWanted(model);
    setParams({}, { replace: true });
  }, [params, setParams]);
  const highlighted = catalog ? highlightedName(wanted, catalog) : null;

  const status = useRef(null);
  useRescueFocus(status, `${!!job} ${!!error}`);

  const blocked = job
    ? t("compression.blocked.job")
    : busy
      ? t("compression.blocked.benchmark")
      : !lossOptionsValid(options)
        ? t("compression.blocked.options")
        : null;

  const measure = async (entry) => {
    const minutes = lastMinutes(entry.result);
    const body = [
      t(options.ngl && options.ngl !== "0" ? "compression.confirm.gpu" : "compression.confirm.cpu"),
      minutes ? t("compression.confirm.lastTime", { n: minutes, count: entry.result.medidas.length }) : t("compression.confirm.unknownTime"),
      entry.lost.length > 0 && t("compression.confirm.lost", { list: entry.lost.join(", ") }),
    ];
    const ok = await confirm({
      title: t("compression.confirm.title", { model: entry.modelo, n: entry.quants.length }),
      body: body.filter(Boolean).join(" "),
      action: t("compression.confirm.action"),
    });
    if (!ok) return;
    setError(null);
    setStarting(entry.modelo);
    try {
      await start(lossBody(entry.modelo, options));
    } catch (e) {
      setError(e);
    } finally {
      setStarting(null);
    }
  };

  const known = (list) => list.some((m) => m.modelo === highlighted);
  return (
    <MeasureFrame lead={t("compression.lead")}>
      <p className="max-w-prose">{t("compression.why")}</p>
      <div ref={status} tabIndex={-1} className="flex flex-col gap-4 empty:hidden">
        {job ? <LossProgress job={job} /> : <LossOutcome />}
        {error && (
          <Callout tone="bad" live title={t("compression.rejected")}>
            {humanizeError(error, t)}{" "}
            {/llama-perplexity/i.test(error.message) && <TextLink to="/engines">{t("measure.engine.manage")}</TextLink>}
          </Callout>
        )}
      </div>
      <QueryState query={candidates} loadingLabel={t("compression.searching")}>
        {(found) => (
          <QueryState query={results}>
            {(measured) => {
              const { measurable, archived } = lossModels(found, measured);
              return (
                <>
                  {highlighted && !known(measurable) && !known(archived) && (
                    <Callout tone="warn">{t("compression.notCandidate", { model: highlighted })}</Callout>
                  )}
                  {measurable.length ? (
                    <Section title={t("compression.models.title")} description={t("compression.models.lead")}>
                      <LossOptions values={options} onChange={setOptions} />
                      <div className="flex flex-col gap-6">
                        {measurable.map((entry) => (
                          <LossModel
                            key={entry.modelo}
                            entry={{ ...entry, result: entry.result && { ...entry.result, files } }}
                            highlighted={entry.modelo === highlighted}
                            blocked={blocked}
                            starting={starting === entry.modelo}
                            onMeasure={measure}
                          />
                        ))}
                      </div>
                    </Section>
                  ) : (
                    <NoCandidates />
                  )}
                  {archived.length > 0 && (
                    <Section title={t("compression.archived.title")} description={t("compression.archived.lead")}>
                      <div className="flex flex-col gap-6">
                        {archived.map((result) => (
                          <section key={result.modelo} aria-label={result.modelo} className="flex flex-col gap-4 border-t border-line pt-6 first:border-0 first:pt-0">
                            <h3 className="break-words text-lg font-semibold">{result.modelo}</h3>
                            <LossTable result={{ ...result, files }} />
                          </section>
                        ))}
                      </div>
                    </Section>
                  )}
                </>
              );
            }}
          </QueryState>
        )}
      </QueryState>
    </MeasureFrame>
  );
}
