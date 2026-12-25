import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { FileQuestion, MessageSquare, RotateCcw, Scale, Trash2 } from "lucide-react";
import { QuantName, RunStatus, Score, useEngineName, useModelName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { isCloud, isImageModel } from "../../lib/domain.js";
import { translateDetail } from "../../lib/errors.js";
import { formatDateTime, formatGb, formatMs, formatNumber, formatSpeed } from "../../lib/format.js";
import { failureOf, isUnstable, outcomeOf, scoreLevel, scoresByGroup, speedLevel, summarizeRun, weakSpots } from "../../lib/runSummary.js";
import { useModel, useRun } from "../../state/queries.js";
import {
  Button,
  Callout,
  Card,
  CodeBlock,
  EmptyState,
  Meta,
  Page,
  QueryState,
  Section,
  Stat,
  StatRow,
  Term,
} from "../../ui/index.js";
import { QuestionList, Questions } from "./Questions.jsx";
import { RunConfig } from "./RunConfig.jsx";
import { RunPicker } from "./RunPicker.jsx";
import { ExportButtons, StopButton, useRemoveRuns } from "./runActions.jsx";

const back = (t) => ({ to: "/results", label: t("results.title") });

const OUTCOME_TONE = { nothing: "bad", error: "bad", cancelled: "neutral", interrupted: "warn", partial: "warn", running: "neutral" };

// Lo que no fue bien, antes que las cifras.
function Outcome({ summary }) {
  const { t } = useI18n();
  const outcome = outcomeOf(summary);
  if (outcome === "done") return null;
  const { answered, total } = summary;
  const failures = new Set(summary.items.map((i) => failureOf(i.error)));
  const unfinished = !["nothing", "partial"].includes(outcome) && (answered > 0 || outcome !== "running");
  return (
    <Callout
      tone={OUTCOME_TONE[outcome] ?? "warn"}
      title={t(`results.outcome.${OUTCOME_TONE[outcome] ? outcome : "noData"}`, { n: total - answered, total })}
      actions={
        outcome === "running" && (
          <>
            <Button size="sm" to="/measure/live">
              {t("results.list.progress")}
            </Button>
            <StopButton id={summary.id} inSweep={!!summary.sweepId} />
          </>
        )
      }
    >
      {unfinished && <p>{answered ? t("results.outcome.someData", { n: answered, total }) : t("results.outcome.noData")}</p>}
      {/* Si todas fallaron por lo mismo, el motivo se dice aquí. */}
      {outcome !== "cancelled" && outcome !== "running" && !answered && failures.size === 1 && <p>{t(`results.failure.${[...failures][0] ?? "other"}`)}</p>}
      {summary.error && <CodeBlock className="mt-3" label={t("results.run.technical")}>{translateDetail(summary.error, t)}</CodeBlock>}
    </Callout>
  );
}

function Conclusion({ summary, usable }) {
  const { t, lang } = useI18n();
  const weak = weakSpots(summary.items);
  const speed = speedLevel(summary.speed);
  const score = scoreLevel(summary.score);
  return (
    <Section title={t("results.run.conclusion")}>
      <Card className="flex flex-col gap-4">
        <div className="flex max-w-prose flex-col gap-2 text-lg">
          {speed && <p>{t(`results.speed.${speed}`, { value: formatSpeed(summary.speed, lang) })}</p>}
          {isUnstable(summary) && <p>{t("results.speed.unstable")}</p>}
          {score && <p>{t(`results.accuracy.${score}`, { value: formatNumber(summary.score, lang) })}</p>}
          {weak.length > 0 ? (
            <p>
              {t("results.weak", { list: "\u0000" }).split("\u0000")[0]}
              <QuestionList items={weak} />.
            </p>
          ) : (
            score && <p>{t("results.weakNone")}</p>
          )}
        </div>
        {usable && (
          <Button icon={MessageSquare} className="self-start" to={`/use?model=${encodeURIComponent(summary.model)}&quant=${summary.quant}`}>
            {t("results.run.use")}
          </Button>
        )}
      </Card>
    </Section>
  );
}

function Figures({ summary, cloud }) {
  const { t, lang } = useI18n();
  const margin = (value, format) =>
    value == null ? t("results.run.noMargin") : t("results.run.margin", { value: format(value) });
  return (
    <Section title={t("results.run.figures")} description={t("results.run.figuresNote", { n: summary.answered })}>
      <StatRow>
        <Stat
          label={<Term k="speed">{t("results.list.speed")}</Term>}
          value={formatSpeed(summary.speed, lang)}
          hint={summary.speed != null && margin(summary.speedMargin, (v) => formatNumber(v, lang, 1))}
        />
        <Stat
          label={<Term k="ttft">{t("results.compare.metric.ttft")}</Term>}
          value={formatMs(summary.ttft, lang)}
          hint={summary.ttft != null && margin(summary.ttftMargin, (v) => formatMs(v, lang))}
        />
        <Stat label={<Term k="score">{t("results.list.score")}</Term>} value={<Score value={summary.score} bar={false} />} />
        <Stat
          label={<Term k="vram">{t("results.compare.metric.vram")}</Term>}
          value={formatGb(summary.vram, lang)}
          hint={cloud ? t("results.run.cloudMemory") : summary.vram != null && t("results.run.sharedMemory")}
        />
        {!cloud && <Stat label={t("results.config.ram")} value={formatGb(summary.ram, lang)} hint={summary.ram != null && t("results.run.systemRam")} />}
      </StatRow>
    </Section>
  );
}

// En qué es bueno. Con un solo tema diría lo mismo que la nota general.
function ByTopic({ summary }) {
  const { t } = useI18n();
  const groups = scoresByGroup(summary.items);
  if (groups.length < 2) return null;
  return (
    <Section title={t("results.run.byTopic")} description={t("results.run.byTopicNote")}>
      <StatRow>
        {groups.map(({ group, n, score }) => (
          <Stat
            key={group}
            label={t(`domain.prompt.group.${group}`)}
            value={<Score value={score} bar={false} />}
            hint={t("results.run.topicCount", { n })}
          />
        ))}
      </StatRow>
    </Section>
  );
}

function RunDetail({ detail }) {
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  const modelName = useModelName();
  const engineName = useEngineName();
  const removeRuns = useRemoveRuns();
  const [picking, setPicking] = useState(false);
  const summary = summarizeRun(detail);
  const { data: model } = useModel(summary.model);
  const cloud = isCloud(summary.engine);
  const running = summary.status === "running";
  // Usar solo carga modelos del catálogo en llama.cpp, y no el fichero local de una prueba.
  const usable = !!model?.hf_gguf && !isImageModel(model) && !summary.opts.local_path && summary.engine === "llamacpp";

  const remove = async () => {
    const removed = await removeRuns([summary.id]);
    if (removed?.length) navigate("/results", { replace: true });
  };

  return (
    <Page
      title={modelName(summary.model)}
      back={back(t)}
      lead={
        <Meta>
          {summary.quant ? <QuantName quant={summary.quant} /> : null}
          {engineName(summary.engine)}
          {formatDateTime(summary.ts, lang)}
        </Meta>
      }
      actions={
        !running && (
          <>
            {summary.answered > 0 && (
              <Button icon={Scale} onClick={() => setPicking(true)}>
                {t("results.run.compare")}
              </Button>
            )}
            <Button variant="primary" icon={RotateCcw} to={`/measure?repeat=${summary.id}`}>
              {t("results.run.repeat")}
            </Button>
          </>
        )
      }
    >
      <div className="-mt-4 flex empty:hidden flex-wrap items-center gap-3">
        {outcomeOf(summary) !== "nothing" && <RunStatus status={summary.status} />}
        {summary.notes && (
          <p>
            <span className="text-muted">{t("results.run.notes")}:</span> {summary.notes}
          </p>
        )}
      </div>
      <Outcome summary={summary} />
      {summary.answered > 0 && (
        <>
          <Conclusion summary={summary} usable={usable} />
          <ByTopic summary={summary} />
          <Figures summary={summary} cloud={cloud} />
        </>
      )}
      {summary.items.length > 0 && (
        <Section title={t("results.run.questions")} description={t("results.run.questionsNote")}>
          <Questions items={summary.items} cloud={cloud} />
        </Section>
      )}
      <RunConfig summary={summary} cloud={cloud} />
      {!running && (
        <Section title={t("results.run.actions")}>
          <div className="flex flex-wrap gap-3">
            {summary.items.length > 0 && <ExportButtons ids={[summary.id]} size="md" />}
            <Button variant="danger" icon={Trash2} onClick={remove}>
              {t("results.run.remove")}
            </Button>
          </div>
        </Section>
      )}
      <RunPicker
        open={picking}
        onOpenChange={setPicking}
        exclude={[summary.id]}
        onPick={(id) => navigate(`/results/compare?ids=${summary.id},${id}`)}
      />
    </Page>
  );
}

export default function RunPage() {
  const { t } = useI18n();
  const { id } = useParams();
  const query = useRun(id);
  if (query.data) return <RunDetail detail={query.data} />;
  if (query.error?.status === 404) {
    return (
      <Page title={t("results.run.missing")} back={back(t)}>
        <EmptyState icon={FileQuestion} title={t("results.run.missing")} action={<Button to="/results">{t("results.title")}</Button>}>
          {t("results.run.missingBody")}
        </EmptyState>
      </Page>
    );
  }
  return (
    <Page title={t("results.title")} back={back(t)}>
      <QueryState query={query}>{() => null}</QueryState>
    </Page>
  );
}
