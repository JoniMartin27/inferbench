// Lo que pasa con el modelo elegido: cargando, fallido o listo.
import { useState } from "react";
import { MessageSquare, Power, Sparkles, X } from "lucide-react";
import { QuantName, useModelName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { translateDetail } from "../../lib/errors.js";
import { formatNumber, formatPercent } from "../../lib/format.js";
import { loadFailure } from "../../lib/serveForm.js";
import { useServe } from "../../state/serve.js";
import { Button, Callout, Card, CodeBlock, Disclosure, Meta, ProgressBar, Steps, useToast } from "../../ui/index.js";

// El backend cuenta los pasos en su mensaje, no en la fase.
function stepOf({ phase, message }) {
  if (phase === "starting") return 2;
  return /binary|preparing engine/i.test(message || "") ? 0 : 1;
}

export function LoadingPanel({ status }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const modelName = useModelName();
  const { unload } = useServe();
  const [busy, setBusy] = useState(false);
  const current = stepOf(status);
  const cancel = async () => {
    setBusy(true);
    try {
      await unload();
      toast.info(t("use.loading.cancelled"));
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };
  const detail = [
    <ProgressBar key="engine" hideLabel label={t("use.loading.engine")} value={status.progress ?? undefined} />,
    <ProgressBar key="model" hideLabel label={t("use.loading.model")} value={status.progress ?? undefined} />,
    <p key="start" className="text-muted">{t("use.loading.startNote")}</p>,
  ];
  return (
    <Card className="flex flex-col gap-6">
      <div>
        <h2 role="status" className="text-xl font-semibold">
          {t("use.loading.title", { model: modelName(status.model_id) })}
        </h2>
        {status.quant && status.modality !== "image" && <QuantName quant={status.quant} />}
      </div>
      <Steps
        label={t("use.loading.steps")}
        steps={["engine", "model", "start"].map((id, i) => ({
          id,
          label: i === current && status.progress != null && i < 2 ? `${t(`use.loading.${id}`)} · ${formatPercent(status.progress, lang)}` : t(`use.loading.${id}`),
          state: i < current ? "done" : i === current ? "current" : "pending",
          detail: i === current && detail[i],
        }))}
      />
      <Button className="self-start" icon={X} loading={busy} onClick={cancel}>
        {t("use.loading.cancel")}
      </Button>
    </Card>
  );
}

export function LoadFailed({ status, onRetry }) {
  const { t } = useI18n();
  const modelName = useModelName();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const reason = loadFailure(status.message);
  const translated = translateDetail(status.message, t);
  const known = translated !== status.message;
  const retry = async () => {
    setBusy(true);
    try {
      await onRetry();
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };
  return (
    <Callout
      tone="bad"
      live
      title={t("use.failure.title", { model: modelName(status.model_id) })}
      actions={
        <Button size="sm" loading={busy} onClick={retry}>
          {t("common.retry")}
        </Button>
      }
    >
      <p>{known ? translated : t(`use.failure.${reason ?? "other"}`)}</p>
      <Disclosure title={t("common.technicalDetail")} defaultOpen={!known && !reason} className="mt-2">
        <CodeBlock label={t("common.technicalDetail")} maxHeight="max-h-48">
          {status.message}
        </CodeBlock>
      </Disclosure>
    </Callout>
  );
}

// Qué hay cargado y cómo soltarlo.
export function LoadedBar({ status, onChange }) {
  const { t, lang } = useI18n();
  const modelName = useModelName();
  const toast = useToast();
  const { unload } = useServe();
  const [busy, setBusy] = useState(false);
  const image = status.modality === "image";
  const Icon = image ? Sparkles : MessageSquare;
  const free = async () => {
    setBusy(true);
    try {
      await unload();
      toast.ok(t("use.loaded.unloaded"));
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };
  return (
    <section
      aria-label={t("use.loaded.label")}
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-2xl border border-line bg-surface px-5 py-3.5"
    >
      <div className="flex min-w-0 items-center gap-3">
        <Icon size={20} className="shrink-0 text-ok" aria-hidden />
        <div className="min-w-0">
          <p className="break-words font-semibold">{modelName(status.model_id)}</p>
          {!image && (
            <Meta className="text-sm">
              <QuantName quant={status.quant} />
              {!!status.context && t("use.loaded.context", { n: formatNumber(status.context, lang) })}
            </Meta>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {onChange && (
          <Button size="sm" onClick={onChange}>
            {t("use.loaded.change")}
          </Button>
        )}
        <Button size="sm" icon={Power} loading={busy} onClick={free}>
          {t("use.loaded.unload")}
        </Button>
      </div>
    </section>
  );
}
