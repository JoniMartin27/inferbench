import { useI18n, useT } from "../../i18n/index.jsx";
import { useModelName } from "../../components/domain.jsx";
import { httpStatus } from "../../lib/errors.js";
import { formatDateTime } from "../../lib/format.js";
import { useBenchmark } from "../../state/benchmark.jsx";
import { Button, Callout, ErrorState, Loading } from "../../ui/index.js";
import { AdvancedSettings } from "./AdvancedSettings.jsx";
import { LaunchSummary } from "./LaunchSummary.jsx";
import { MeasureFrame } from "./MeasureFrame.jsx";
import { ModelStep } from "./ModelStep.jsx";
import { QuestionsStep } from "./QuestionsStep.jsx";
import { VersionStep } from "./VersionStep.jsx";
import { useEntryParams } from "./useEntryParams.js";
import { useMeasureForm } from "./useMeasureForm.js";

function RunningNotice() {
  const t = useT();
  const modelName = useModelName();
  const { busy, config } = useBenchmark();
  if (!busy) return null;
  return (
    <Callout
      title={config?.model ? t("measure.running.title", { model: modelName(config.model) }) : t("measure.running.titleUnknown")}
      actions={
        <Button size="sm" to="/measure/live">
          {t("measure.running.see")}
        </Button>
      }
    >
      {t("measure.running.body")}
    </Callout>
  );
}

function RepeatNotice({ repeat, makeExact, reset }) {
  const { t, lang } = useI18n();
  const modelName = useModelName();
  if (!repeat) return null;
  if (repeat.loading) return <Loading label={t("measure.repeat.loading")} className="py-0" />;
  if (httpStatus(repeat.error) === 404) return <Callout tone="warn" live title={t("measure.repeat.error")}>{t("measure.repeat.gone")}</Callout>;
  if (repeat.error) return <ErrorState error={repeat.error} title={t("measure.repeat.error")} />;
  const pinned = Object.keys(repeat.run.opts.engine_opts ?? {}).length > 0;
  return (
    <Callout
      live
      title={t("measure.repeat.title", { model: modelName(repeat.run.model), date: formatDateTime(repeat.run.ts, lang) })}
      actions={
        <>
          {pinned && !repeat.exact && (
            <Button size="sm" onClick={makeExact}>
              {t("measure.repeat.exact")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={reset}>
            {t("measure.repeat.reset")}
          </Button>
        </>
      }
    >
      {t(repeat.exact ? "measure.repeat.bodyExact" : "measure.repeat.body")}
    </Callout>
  );
}

export default function MeasurePage() {
  const measure = useMeasureForm();
  const entry = useEntryParams(measure.setForm, measure.models);
  return (
    <MeasureFrame>
      <RunningNotice />
      <RepeatNotice {...entry} />
      <div className="grid items-start gap-x-10 gap-y-10 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="flex min-w-0 flex-col gap-10">
          <ModelStep measure={measure} />
          <VersionStep measure={measure} />
          <QuestionsStep measure={measure} />
          <AdvancedSettings measure={measure} />
        </div>
        {/* A la vista mientras se elige; en estrecho, al final, que es cuando hace falta. */}
        <div className="lg:sticky lg:top-6">
          <LaunchSummary measure={measure} />
        </div>
      </div>
    </MeasureFrame>
  );
}
