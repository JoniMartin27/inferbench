// Lo que está en marcha, visible desde cualquier página: nada trabaja a escondidas y todo se
// puede detener desde aquí. Cada actividad se calla en su propia página, que ya la enseña.
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { Loader2, MessageSquare } from "lucide-react";
import { useT } from "../i18n/index.jsx";
import { useEngineName, useModelName } from "../components/domain.jsx";
import { useBenchmark } from "../state/benchmark.jsx";
import { useInstalls } from "../state/installs.jsx";
import { useQuality } from "../state/quality.jsx";
import { useServe } from "../state/serve.js";
import { Button, ProgressBar, useToast } from "../ui/index.js";

const known = (n) => (typeof n === "number" ? n : null);

function Item({ icon: Icon = Loader2, title, detail, progress, to, seeLabel, action }) {
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await action.run();
      if (action.done) toast.ok(action.done);
      document.querySelector("main")?.focus(); // esta fila desaparece
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-2 py-2.5">
      <div className="flex min-w-0 grow basis-full items-center gap-3 sm:basis-0">
        <Icon size={18} className={Icon === Loader2 ? "shrink-0 animate-spin text-accent-text" : "shrink-0 text-ok"} aria-hidden />
        <p className="min-w-0">
          <span className="font-semibold">{title}</span>
          {detail && <span className="text-muted"> · {detail}</span>}
        </p>
      </div>
      {progress !== undefined && <ProgressBar value={progress} label={title} hideLabel className="w-40" />}
      <div className="flex gap-2">
        <Button size="sm" to={to}>
          {seeLabel ?? t("shell.activity.see")}
        </Button>
        {action && (
          <Button size="sm" variant="ghost" loading={busy} onClick={run}>
            {action.label}
          </Button>
        )}
      </div>
    </li>
  );
}

function BenchmarkItem() {
  const t = useT();
  const modelName = useModelName();
  const { running, sweep, starting, progress, results, config, stop } = useBenchmark();
  const model = modelName(config?.model);
  const answered = results.filter((r) => r.run_id === running).length;
  const step =
    progress.step === "measure" && progress.total
      ? t("shell.activity.measuringProgress", { done: answered, total: progress.total })
      : t(`domain.step.${progress.step}`);
  const pct = progress.step === "measure" ? (100 * answered) / (progress.total || 1) : known(progress.pct);

  if (sweep) {
    const total = sweep.queue?.length ?? 0;
    const done = Math.max(1, sweep.runs.length);
    return (
      <Item
        title={t("shell.activity.sweep", { model })}
        detail={`${t("shell.activity.sweepProgress", { done, total })} · ${step}`}
        progress={total ? (100 * (done - 1) + (pct ?? 0)) / total : null}
        to="/measure/live"
        action={{ label: t("shell.activity.stop"), run: stop, done: t("shell.activity.sweepStopped") }}
      />
    );
  }
  return (
    <Item
      title={t("shell.activity.measuring", { model })}
      detail={starting ? t("shell.activity.starting") : step}
      progress={starting ? null : pct}
      to="/measure/live"
      action={running && { label: t("shell.activity.stop"), run: stop, done: t("shell.activity.stopped") }}
    />
  );
}

export function ActivityDock() {
  const t = useT();
  const { pathname } = useLocation();
  const modelName = useModelName();
  const engineName = useEngineName();
  const benchmark = useBenchmark();
  const quality = useQuality();
  const { installing } = useInstalls();
  const serve = useServe();

  const items = [];
  if (benchmark.busy && pathname !== "/measure/live") items.push(<BenchmarkItem key="benchmark" />);
  if (quality.job && pathname !== "/measure/compression") {
    const { job } = quality;
    items.push(
      <Item
        key="quality"
        title={t("shell.activity.quality", { model: job.model })}
        detail={job.quant}
        progress={job.total ? (100 * job.done) / job.total : null}
        to="/measure/compression"
        action={{ label: t("shell.activity.stop"), run: quality.cancel }}
      />,
    );
  }
  // Durante una prueba, la instalación ya sale como un paso suyo.
  if (pathname !== "/engines" && !benchmark.busy) {
    for (const [id, evt] of Object.entries(installing)) {
      items.push(
        <Item
          key={`install-${id}`}
          title={t("shell.activity.installing", { engine: engineName(id) })}
          progress={known(evt?.pct)}
          to="/engines"
        />,
      );
    }
  }
  if (pathname !== "/use" && (serve.loading || serve.ready)) {
    const { status } = serve;
    const model = modelName(status.model_id);
    const unload = { run: serve.unload, done: t("shell.activity.unloaded") };
    items.push(
      serve.loading ? (
        <Item
          key="serve"
          title={t("shell.activity.loading", { model })}
          progress={known(status.progress)}
          to="/use"
          action={{ ...unload, label: t("common.cancel"), done: null }}
        />
      ) : (
        <Item
          key="serve"
          icon={MessageSquare}
          title={t(status.modality === "image" ? "shell.activity.loadedImage" : "shell.activity.loaded", { model })}
          to="/use"
          seeLabel={t("shell.activity.openChat")}
          action={{ ...unload, label: t("shell.activity.unload") }}
        />
      ),
    );
  }

  if (!items.length) return null;
  return (
    <section aria-label={t("shell.activity.label")} className="border-t border-line bg-surface px-6 lg:px-10">
      <ul className="mx-auto max-w-page divide-y divide-line">{items}</ul>
    </section>
  );
}

// Avisa al terminar algo que se dejó en marcha y ya no se está mirando.
export function ActivityToasts() {
  const t = useT();
  const toast = useToast();
  const { pathname } = useLocation();
  const path = useRef(pathname);
  path.current = pathname;
  const modelName = useModelName();
  const { last, config } = useBenchmark();
  const { last: lastQuality } = useQuality();
  const { status } = useServe();

  useEffect(() => {
    if (!last || last.cancelled || path.current === "/measure/live") return;
    const vars = { model: modelName(config?.model) };
    const action = { label: t("shell.activity.seeResult"), to: "/measure/live" };
    if (last.failed) toast.error(t("shell.activity.failed", vars), { action });
    else toast.ok(t(last.kind === "sweep" ? "shell.activity.sweepFinished" : "shell.activity.finished", vars), { action });
    // Solo cuando termina algo: ni al cambiar de idioma ni de página.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last]);

  useEffect(() => {
    if (!lastQuality || path.current === "/measure/compression") return;
    if (lastQuality.outcome === "cancelled") toast.ok(t("shell.activity.qualityStopped"));
    else if (lastQuality.outcome === "error") toast.error(new Error(lastQuality.error || ""));
    else if (lastQuality.outcome === "lost") toast.error(t("compression.outcome.lost", { model: lastQuality.model }));
    else {
      toast.ok(t("shell.activity.qualityFinished", { model: lastQuality.model }), {
        action: { label: t("shell.activity.seeResult"), to: "/measure/compression" },
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastQuality]);

  const phase = status?.phase;
  const before = useRef(phase);
  useEffect(() => {
    const wasLoading = before.current === "downloading" || before.current === "starting";
    before.current = phase;
    if (!wasLoading || path.current === "/use") return;
    const model = modelName(status.model_id);
    const action = { label: t("shell.activity.openChat"), to: "/use" };
    if (phase === "ready") toast.ok(t("shell.activity.loadedToast", { model }), { action });
    else if (phase === "error") toast.error(t("shell.activity.serveFailed", { model }), { action });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  return null;
}
