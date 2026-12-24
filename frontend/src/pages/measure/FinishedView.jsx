// Lo último que se ha medido en esta sesión: la conclusión primero, los datos después.
import { useI18n, useT } from "../../i18n/index.jsx";
import { useModelName } from "../../components/domain.jsx";
import { humanizeError } from "../../lib/errors.js";
import { NO_DATA, formatMs, formatNumber, formatSpeed, formatSpeeds } from "../../lib/format.js";
import { bestVersion, failureHelp, speedLevel, summarize, versionRows, wordsPerSecond } from "../../lib/measureSummary.js";
import { ENGINES, isCloud } from "../../lib/domain.js";
import { useBenchmark } from "../../state/benchmark.jsx";
import { useModules } from "../../state/modules.jsx";
import { Button, Callout, Section, Stat, StatRow, Term, TextLink } from "../../ui/index.js";
import { EventLog } from "./EventLog.jsx";
import { Fix } from "./LaunchSummary.jsx";
import { ResultsTable } from "./ResultsTable.jsx";
import { VersionsTable } from "./VersionsTable.jsx";

function Failure({ failure }) {
  const t = useT();
  const { quant, error, code } = failure;
  const help = failureHelp(error);
  return (
    <Callout tone="bad" title={quant && quant !== "none" ? t("measure.done.failedVersion", { quant }) : t("measure.done.why")}>
      <p className="break-words">{code ? t(`shell.run.${code}`) : humanizeError(error, t)}</p>
      {help && (
        <div className="mt-3">
          <Fix reason={help} />
        </div>
      )}
    </Callout>
  );
}

// Fallos de preguntas sueltas dentro de una prueba que sí terminó.
function QuestionErrors({ results }) {
  const t = useT();
  const reasons = [...new Set(results.map((r) => r.error).filter((e) => e && e !== "cancelled"))];
  if (!reasons.length) return null;
  return (
    <Callout tone="warn" title={t("measure.done.questionErrors")}>
      <ul className="flex flex-col gap-1">
        {reasons.map((reason) => (
          <li key={reason} className="break-words">
            {humanizeError(reason, t)}
          </li>
        ))}
      </ul>
    </Callout>
  );
}

function SpeedSentence({ summary }) {
  const { t, lang } = useI18n();
  const { tps, quality } = summary;
  const words = wordsPerSecond(tps);
  return (
    <>
      {t(`measure.done.speed.${speedLevel(tps) ?? "unknown"}`, { words: formatNumber(words, lang, words < 10 ? 1 : 0) })}{" "}
      {quality != null && t("measure.done.score", { score: formatNumber(quality, lang) })}
    </>
  );
}

function BestSentence({ verdict }) {
  const { t, lang } = useI18n();
  const { best, other, reason, prompts } = verdict;
  const faster = Math.abs(best.speed / other.speed - 1) * 100;
  const [speed, otherSpeed] = formatSpeeds(best.speed, other.speed, lang);
  return (
    <>
      {t(`measure.best.${reason}`, {
        best: best.quant,
        other: other.quant,
        score: formatNumber(best.score, lang),
        otherScore: formatNumber(other.score, lang),
        speed,
        otherSpeed,
        faster: formatNumber(faster, lang, faster < 0.1 ? 2 : faster < 10 ? 1 : 0),
      })}{" "}
      {prompts < 5 && <span className="text-muted">{t("measure.best.fewQuestions", { n: prompts })}</span>}
    </>
  );
}

function Actions({ last, config, ids, versions, results }) {
  const t = useT();
  const { isEnabled } = useModules();
  const history = isEnabled("history");
  const comparing = last.kind === "sweep";
  const measured = ids.filter((id) => results.some((r) => r.run_id === id && !r.error));
  const verdict = comparing ? bestVersion(versions) : null;
  // Las mismas pruebas de las que sale la conclusión: con otra a medias, la comparación diría otra cosa.
  const compared = verdict?.run_ids ?? measured;
  const details = measured.length > 1 ? `/results/compare?ids=${compared.join(",")}` : measured.length ? `/results/${measured[0]}` : null;
  const repeat = ids.length && history ? `/measure?repeat=${ids[0]}${comparing ? `&versions=${versions.map((v) => v.quant).join(",")}` : ""}` : "/measure";
  // Usar solo carga modelos del catálogo con llama.cpp.
  const usable = config?.engine === "llamacpp" && !config.local_path && !last.failed && measured.length > 0 && isEnabled("serve");
  const quant = comparing ? verdict?.best.quant : config?.quant;
  return (
    <div className="flex flex-wrap gap-3">
      {details && history && (
        <Button variant="primary" to={details}>
          {t(measured.length > 1 ? "measure.done.compare" : "measure.done.details")}
        </Button>
      )}
      <Button to={repeat} variant={details && history ? "secondary" : "primary"}>
        {t("measure.done.repeat")}
      </Button>
      {usable && (
        <Button to={`/use?model=${encodeURIComponent(config.model)}${quant ? `&quant=${encodeURIComponent(quant)}` : ""}`}>
          {t("common.useModel")}
        </Button>
      )}
    </div>
  );
}

export function FinishedView({ headingRef }) {
  const { t, lang } = useI18n();
  const modelName = useModelName();
  const { last, config, results, failures, substitutions, events } = useBenchmark();
  const comparing = last.kind === "sweep";
  const ids = comparing ? last.run_ids : [last.run_id];
  const model = modelName(config?.model);
  const total = config?.prompts?.length ?? 0;
  const versions = comparing
    ? versionRows({
        queue: config?.sweepQuants ?? [],
        runs: ids.map((run_id) => ({ run_id })),
        current: null,
        results,
        failures,
        substitutions,
        total,
        cancelled: last.cancelled,
        finished: true,
      })
    : [];
  const verdict = comparing ? bestVersion(versions) : null;
  const summary = summarize(results);
  const swapped = !comparing && substitutions[last.run_id];
  const nothing = summary.answered === 0;

  const heading = last.cancelled
    ? t(comparing ? "measure.done.headingStoppedSeveral" : "measure.done.headingStopped", { model })
    : nothing
      ? t("measure.done.headingFailed", { model })
      : t(comparing ? "measure.done.headingSeveral" : "measure.done.heading", { model });

  return (
    <>
      <section aria-labelledby="measure-done" className="flex flex-col gap-5">
        <div className="max-w-prose">
          <h2 id="measure-done" ref={headingRef} tabIndex={-1} className="text-2xl font-semibold">
            {heading}
          </h2>
          {last.cancelled && <p className="mt-2 text-muted">{t(nothing ? "measure.done.stoppedNothing" : "measure.done.stoppedPartial")}</p>}
          {!nothing && !comparing && (
            <p className="mt-2 text-lg">
              <SpeedSentence summary={summary} />
            </p>
          )}
          {verdict && (
            <p className="mt-2 text-lg">
              <BestSentence verdict={verdict} />
            </p>
          )}
          {comparing && !verdict && !last.cancelled && !nothing && <p className="mt-2 text-muted">{t("measure.best.unknown")}</p>}
        </div>
        {swapped && (
          <Callout tone="warn" title={t("measure.done.substitutedTitle", { quant: swapped })}>
            {t("measure.done.substituted", { asked: config?.quant, quant: swapped })}
          </Callout>
        )}
        {failures.map((failure, i) => (
          <Failure key={failure.run_id ?? i} failure={failure} />
        ))}
        {!nothing && !comparing && (
          <StatRow>
            <Stat label={<Term k="speed">{t("measure.table.speed")}</Term>} value={formatSpeed(summary.tps, lang)} />
            <Stat label={<Term k="ttft">{t("measure.table.wait")}</Term>} value={formatMs(summary.ttft, lang)} />
            <Stat
              label={<Term k="score">{t("measure.table.score")}</Term>}
              value={summary.quality == null ? NO_DATA : `${formatNumber(summary.quality, lang)}/100`}
            />
            <Stat label={t("measure.done.questions")} value={t("measure.done.ofTotal", { n: summary.answered, total: total || results.length })} />
          </StatRow>
        )}
        {comparing && versions.length > 0 && <VersionsTable rows={versions} best={verdict?.best.quant} />}
        <Actions last={last} config={config} ids={ids} versions={versions} results={results} />
        {config?.keep_alive && !last.cancelled && !nothing && (
          <p className="text-muted">
            {t("measure.done.keptAlive")} <TextLink to="/engines">{t("measure.engine.manage")}</TextLink>
          </p>
        )}
      </section>
      {/* Detenida sin acabar ninguna pregunta: una tabla de guiones no dice nada. */}
      {results.length > 0 && !(last.cancelled && nothing) && (
        <Section title={t("measure.done.byQuestion")}>
          <QuestionErrors results={failures.length ? [] : results} />
          <ResultsTable
            results={results}
            showVersion={comparing}
            substitutions={substitutions}
            cloud={isCloud(config?.engine) || !ENGINES[config?.engine]}
          />
        </Section>
      )}
      <EventLog events={events} />
    </>
  );
}
