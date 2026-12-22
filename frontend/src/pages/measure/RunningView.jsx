// Una prueba o una comparación en marcha.
import { useState } from "react";
import { Square } from "lucide-react";
import { useI18n, useT } from "../../i18n/index.jsx";
import { PromptName, QuantName, useEngineName, useModelName } from "../../components/domain.jsx";
import { formatBytes, formatMs, formatNumber, formatSpeed } from "../../lib/format.js";
import { ENGINES } from "../../lib/domain.js";
import { stepStates, stepsFor, versionRows, wordsPerSecond } from "../../lib/measureSummary.js";
import { useBenchmark } from "../../state/benchmark.jsx";
import { Button, Callout, Card, Loading, Meta, ProgressBar, Section, Steps, useConfirm, useToast } from "../../ui/index.js";
import { EventLog } from "./EventLog.jsx";
import { ResultsTable } from "./ResultsTable.jsx";
import { VersionsTable } from "./VersionsTable.jsx";

function StopButton({ comparing, stopping, onStop }) {
  const t = useT();
  const confirm = useConfirm();
  const ask = async () => {
    const ok = await confirm({
      title: t(comparing ? "measure.stop.titleSeveral" : "measure.stop.title"),
      body: t("measure.stop.body"),
      action: t(comparing ? "measure.stop.several" : "measure.stop.action"),
      cancel: t("measure.stop.keep"),
      danger: true,
    });
    if (ok) onStop();
  };
  return (
    <Button variant="danger" icon={Square} loading={stopping} onClick={ask}>
      {t(stopping ? "measure.stop.stopping" : comparing ? "measure.stop.several" : "measure.stop.action")}
    </Button>
  );
}

// Descarga del motor o del modelo. Sin `size` todavía se está buscando o descomprimiendo.
function DownloadDetail({ progress }) {
  const { t, lang } = useI18n();
  const { phase = "", size, downloaded, pct, attempt, max, name } = progress;
  if (phase.includes("retry")) return <p className="text-muted">{t("measure.live.retrying", { n: attempt ?? 1, max: max ?? "—" })}</p>;
  if (phase === "extract") return <ProgressBar value={null} label={t("measure.live.extracting")} detail="" />;
  if (!size || phase.includes("ready")) return <ProgressBar value={null} label={t("measure.live.checkingFiles")} detail="" />;
  if (phase.includes("verify")) return <ProgressBar value={null} label={t("measure.live.verifying")} detail="" />;
  return (
    <ProgressBar
      value={pct ?? (100 * (downloaded ?? 0)) / size}
      label={name ? t("measure.live.downloadingFile", { name }) : t("measure.live.downloading")}
      detail={t("measure.live.bytes", { done: formatBytes(downloaded ?? 0, lang), total: formatBytes(size, lang) })}
    />
  );
}

function QuestionDetail({ progress, answered }) {
  const { t, lang } = useI18n();
  const { total, prompt, warmup, iter, iters, tps, ttft } = progress;
  if (!total) return null;
  const speed = tps ? t("measure.live.speed", { speed: formatSpeed(tps, lang), words: formatNumber(wordsPerSecond(tps), lang) }) : null;
  return (
    <div className="flex flex-col gap-3">
      <ProgressBar
        value={(100 * answered) / total}
        label={t("measure.live.question", { n: Math.min(answered + 1, total), total })}
        detail={t("measure.live.answered", { n: answered })}
      />
      <div>
        {prompt && (
          <p className="font-semibold">
            <PromptName id={prompt} />
          </p>
        )}
        {/* Alto reservado: si no, la página salta cada vez que empieza una respuesta. */}
        <Meta className="min-h-6 tabular">
          {warmup && t("measure.live.warmup")}
          {!warmup && iter > 0 && t("measure.live.repeat", { n: iter, total: iters })}
          {ttft != null && t("measure.live.firstWord", { time: formatMs(ttft, lang) })}
          {speed}
        </Meta>
      </div>
    </div>
  );
}

function CurrentSteps({ config, progress, answered }) {
  const t = useT();
  const steps = stepsFor(config);
  const docker = ENGINES[config?.engine]?.group === "docker";
  const details = {
    install: <DownloadDetail progress={progress} />,
    download: <DownloadDetail progress={progress} />,
    start: <ProgressBar value={null} label={t(docker ? "measure.live.startingDocker" : "measure.live.starting")} detail="" />,
    measure: <QuestionDetail progress={progress} answered={answered} />,
  };
  return (
    <Steps
      label={t("measure.live.steps")}
      steps={stepStates(progress, steps).map(({ id, state }) => ({
        id,
        state,
        label: t(`domain.step.${id}`),
        detail: state === "current" ? details[id] : null,
      }))}
    />
  );
}

export function RunningView() {
  const t = useT();
  const toast = useToast();
  const modelName = useModelName();
  const engineName = useEngineName();
  const benchmark = useBenchmark();
  const { running, starting, sweep, progress, results, events, config, reconnecting, failures, substitutions, stop } = benchmark;
  const [stopping, setStopping] = useState(false);
  const comparing = !!sweep || !!config?.sweepQuants;
  const current = sweep?.runs.find((r) => r.run_id === sweep.current);
  const answered = results.filter((r) => r.run_id === running).length;
  const waiting = progress.step === "waiting";

  const onStop = async () => {
    setStopping(true);
    try {
      await stop();
    } catch (e) {
      setStopping(false);
      toast.error(e);
    }
  };

  const model = config?.model ? modelName(config.model) : null;
  const title = model ? t(comparing ? "measure.live.comparing" : "measure.live.measuring", { model }) : t("measure.live.title");
  const versions = sweep
    ? versionRows({
        queue: sweep.queue,
        runs: sweep.runs,
        current: sweep.current,
        results,
        failures,
        substitutions,
        total: config?.prompts?.length ?? 0,
        cancelled: sweep.cancelled,
        finished: false,
      })
    : null;

  return (
    <>
      <Section
        title={title}
        description={
          <Meta>
            {config?.engine && engineName(config.engine)}
            {!comparing && config?.quant && <QuantName quant={config.quant} />}
            {t("measure.live.background")}
          </Meta>
        }
        actions={(running || sweep) && <StopButton comparing={comparing} stopping={stopping || !!sweep?.cancelled} onStop={onStop} />}
      >
        {reconnecting && <Callout tone="warn">{t("shell.run.reconnecting")}</Callout>}
        {versions && <VersionsTable rows={versions} />}
        <Card>
          {comparing && current && (
            <p className="mb-4 flex flex-wrap gap-x-2 font-semibold">
              {t("measure.live.now")} <QuantName quant={current.quant} />
            </p>
          )}
          {waiting && <Loading className="pb-5 pt-0" label={t(starting || sweep ? "measure.live.preparing" : "measure.live.waiting")} />}
          <CurrentSteps config={config} progress={progress} answered={answered} />
        </Card>
      </Section>
      {results.length > 0 && (
        <Section title={t("measure.live.soFar")}>
          <ResultsTable results={results} showVersion={comparing} substitutions={substitutions} />
        </Section>
      )}
      <EventLog events={events} />
    </>
  );
}
