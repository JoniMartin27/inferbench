// Medida de pérdida en marcha, y cómo acabó la última de esta sesión.
import { useState } from "react";
import { Square } from "lucide-react";
import { useT } from "../../i18n/index.jsx";
import { humanizeError } from "../../lib/errors.js";
import { useQuality } from "../../state/quality.jsx";
import { Button, Callout, Card, ProgressBar, useConfirm, useToast } from "../../ui/index.js";

export function LossProgress({ job }) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const { cancel } = useQuality();
  const [stopping, setStopping] = useState(false);
  const { model, quant, chunk, done, total } = job;

  const stop = async () => {
    const ok = await confirm({
      title: t("compression.stop.title"),
      body: t("compression.stop.body"),
      action: t("compression.stop.action"),
      cancel: t("compression.stop.keep"),
      danger: true,
    });
    if (!ok) return;
    setStopping(true);
    try {
      await cancel();
    } catch (e) {
      setStopping(false);
      toast.error(e);
    }
  };

  // Tras recargar no se sabe cuántas versiones hay hasta el siguiente aviso.
  const label = quant
    ? total
      ? t("compression.progress.version", { quant, n: Math.min(done + 1, total), total })
      : t("compression.progress.versionOnly", { quant })
    : t("compression.progress.starting");
  return (
    <Card as="section" aria-labelledby="loss-progress" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id="loss-progress" className="text-xl font-semibold">
            {t("compression.progress.title", { model })}
          </h2>
          <p className="mt-1 text-muted">{t("compression.progress.background")}</p>
        </div>
        <Button variant="danger" icon={Square} loading={stopping} onClick={stop}>
          {t(stopping ? "measure.stop.stopping" : "compression.stop.action")}
        </Button>
      </div>
      <p role="status" className="sr-only">
        {label}
      </p>
      <ProgressBar
        value={total ? (100 * done) / total : null}
        label={label}
        detail={chunk != null ? t("compression.progress.chunk", { n: chunk }) : quant ? t("compression.progress.reading") : ""}
      />
    </Card>
  );
}

export function LossOutcome() {
  const t = useT();
  const { last } = useQuality();
  if (!last) return null;
  const { outcome, model, error } = last;
  if (outcome === "error") {
    return (
      <Callout tone="bad" live title={t("compression.outcome.errorTitle", { model })}>
        {humanizeError(error, t)}
      </Callout>
    );
  }
  return (
    <Callout tone={{ done: "ok", lost: "warn" }[outcome] ?? "neutral"} live>
      {t(`compression.outcome.${outcome}`, { model })}
    </Callout>
  );
}
