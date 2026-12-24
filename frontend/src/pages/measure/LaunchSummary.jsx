// Qué va a pasar al empezar, dicho en frases, y el botón. Lo que impide empezar se explica
// aquí mismo, con la forma de resolverlo.
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Play } from "lucide-react";
import { useI18n, useT } from "../../i18n/index.jsx";
import { useEngineName, useModelName } from "../../components/domain.jsx";
import { formModelId, isComparing } from "../../lib/benchmarkConfig.js";
import { ENGINES } from "../../lib/domain.js";
import { humanizeError } from "../../lib/errors.js";
import { formatGb } from "../../lib/format.js";
import { REPEATS, downloadGb, engineState, launchPlan, updatesEngine } from "../../lib/measureForm.js";
import { failureHelp } from "../../lib/measureSummary.js";
import { useBenchmark } from "../../state/benchmark.jsx";
import { useQuality } from "../../state/quality.jsx";
import { useServe } from "../../state/serve.js";
import { Button, Callout, Card, Mono, TextLink, useConfirm, useToast } from "../../ui/index.js";
import { useRescueFocus } from "./useRescueFocus.js";

// Frases del resumen, en el orden en que ocurren las cosas.
function usePlanLines(measure) {
  const { t, lang } = useI18n();
  const engineName = useEngineName();
  const { form, resolved, model, quants, files, cloud, usesFile, versioned, engine } = measure;
  const comparing = isComparing(resolved);
  const wanted = comparing ? resolved.compareQuants : [resolved.quant];
  const questions = resolved.prompts.length;
  const lines = [];
  const add = (key, vars) => lines.push(t(`measure.plan.${key}`, vars));

  if (!formModelId(resolved)) return lines;
  if (questions) {
    add(comparing ? "questionsPerVersion" : "questions", { n: questions, times: REPEATS });
  }
  if (cloud) {
    add("cloud", { engine: engineName(form.engine), n: questions * REPEATS });
    return lines;
  }
  const { state } = engineState(engine);
  if (state === "installs") add("installEngine", { engine: engineName(form.engine) });
  if (!usesFile && updatesEngine(engine, model)) add("updateEngine");
  if (ENGINES[form.engine].group === "docker") add("docker", { engine: engineName(form.engine) });
  if (form.engine === "ollama") add("ollama");
  if (usesFile) add("noDownload");
  else if (versioned && quants && form.engine === "llamacpp") {
    const gb = downloadGb(model, wanted, quants, files);
    if (gb === 0) add("noDownload");
    else if (gb) add("download", { size: formatGb(Math.max(gb, 0.1), lang) });
  }
  if (form.keepAlive && !comparing) add("keepAlive");
  return lines;
}

function Subject({ measure }) {
  const t = useT();
  const modelName = useModelName();
  const { resolved, versioned, checking } = measure;
  const id = formModelId(resolved);
  if (!id) return <p className="text-muted">{t("measure.plan.nothing")}</p>;
  const comparing = isComparing(resolved);
  const quant = resolved.local?.quant && !versioned ? resolved.local.quant : resolved.quant;
  return (
    <div>
      <p className="break-words font-semibold">{modelName(id)}</p>
      <p className="text-muted">
        {comparing && t("measure.plan.versions", { list: resolved.compareQuants.join(", ") || "—" })}
        {!comparing && quant && !checking && (
          <>
            {t("measure.plan.version")} <Mono>{quant}</Mono>
          </>
        )}
      </p>
    </div>
  );
}

// Botón que resuelve lo que está ocupando el equipo, y enlaces a donde se arregla lo demás.
export function Fix({ reason }) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const serve = useServe();
  const quality = useQuality();
  const [busy, setBusy] = useState(false);
  const run = async (question, action, done) => {
    const ok = await confirm({
      title: t(`measure.fix.${question}.title`),
      body: t(`measure.fix.${question}.body`),
      action: t(`measure.fix.${question}.action`),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await action();
      toast.ok(t(done));
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  if (reason === "serve") {
    return (
      <Button size="sm" loading={busy} onClick={() => run("serve", serve.unload, "shell.activity.unloaded")}>
        {t("measure.fix.serve.action")}
      </Button>
    );
  }
  if (reason === "quality") {
    return (
      <Button size="sm" loading={busy} onClick={() => run("quality", quality.cancel, "measure.fix.quality.done")}>
        {t("measure.fix.quality.action")}
      </Button>
    );
  }
  const links = { engine: "/engines", engines: "/engines", key: "/settings/keys", running: "/measure/live", imageModel: "/use" };
  if (!links[reason]) return null;
  return <TextLink to={links[reason]}>{t(`measure.fix.${reason}`)}</TextLink>;
}

export function LaunchSummary({ measure }) {
  const t = useT();
  const navigate = useNavigate();
  const engineName = useEngineName();
  const { start, startSweep, starting } = useBenchmark();
  const [error, setError] = useState(null);
  const button = useRef(null);
  useRescueFocus(button, starting);
  const lines = usePlanLines(measure);
  const { resolved, pending, model, form, engine } = measure;
  const [reason] = pending;
  const help = error && failureHelp(error.message);
  const comparing = isComparing(resolved);

  const reasonText = () => {
    if (reason === "engine") return t(`measure.missing.engineState.${engineState(engine).state}`, { engine: engineName(form.engine) });
    return t(`measure.missing.${reason}`, { model: model?.name ?? form.model, engine: engineName(form.engine) });
  };

  const launch = async () => {
    setError(null);
    const { body, quants } = launchPlan(resolved, measure.typedKey);
    try {
      const started = quants ? await startSweep(body, quants) : await start(body);
      if (started) navigate("/measure/live");
    } catch (e) {
      setError(e);
    }
  };

  return (
    <Card as="section" aria-labelledby="measure-plan" className="flex flex-col gap-4">
      <h2 id="measure-plan" className="text-lg font-semibold">
        {t("measure.plan.title")}
      </h2>
      <Subject measure={measure} />
      {lines.length > 0 && (
        <ul className="flex list-disc flex-col gap-2 pl-5 marker:text-control">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <Button
        ref={button}
        variant="primary"
        icon={Play}
        loading={starting}
        blocked={reason ? reasonText() : null}
        onClick={launch}
        className="self-start"
      >
        {t(comparing ? "measure.plan.startSeveral" : "measure.plan.start")}
      </Button>
      {reason && <Fix reason={reason} />}
      {error && (
        <Callout tone="bad" live title={t("measure.plan.rejected")}>
          <p>{humanizeError(error, t)}</p>
          {help && help !== reason && (
            <div className="mt-3">
              <Fix reason={help} />
            </div>
          )}
        </Callout>
      )}
    </Card>
  );
}
