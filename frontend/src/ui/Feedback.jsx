// Lo que la app le cuenta a la persona: cargando, vacío, error, aviso, progreso.
import { AlertCircle, AlertTriangle, Check, CheckCircle2, Info, Loader2 } from "lucide-react";
import { useI18n, useT } from "../i18n/index.jsx";
import { humanizeError } from "../lib/errors.js";
import { formatPercent } from "../lib/format.js";
import { Button } from "./Button.jsx";
import { cx } from "./cx.js";

const TONES = {
  neutral: { icon: Info, box: "bg-surface-2", color: "text-muted" },
  ok: { icon: CheckCircle2, box: "bg-ok-soft", color: "text-ok" },
  warn: { icon: AlertTriangle, box: "bg-warn-soft", color: "text-warn" },
  bad: { icon: AlertCircle, box: "bg-bad-soft", color: "text-bad" },
};

// Aviso dentro de la página. tone: neutral | ok | warn | bad.
export function Callout({ tone = "neutral", title, children, actions, live = false, className }) {
  const { icon: Icon, box, color } = TONES[tone];
  return (
    <div
      role={live ? (tone === "bad" ? "alert" : "status") : undefined}
      className={cx("flex items-start gap-3 rounded-xl p-4", box, className)}
    >
      <Icon size={20} className={cx("mt-0.5 shrink-0", color)} aria-hidden />
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className={cx("text-fg", title && "mt-0.5")}>{children}</div>}
        {actions && <div className="mt-3 flex flex-wrap gap-2">{actions}</div>}
      </div>
    </div>
  );
}

export function Loading({ label, className }) {
  const t = useT();
  return (
    <div role="status" className={cx("flex items-center gap-3 py-8 text-muted", className)}>
      <Loader2 size={20} className="animate-spin" aria-hidden />
      {label ?? t("common.loading")}
    </div>
  );
}

// No hay nada todavía: qué aparecerá aquí y cómo conseguirlo.
export function EmptyState({ icon: Icon, title, children, action }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-control px-6 py-12 text-center">
      {Icon && <Icon size={28} className="text-muted" aria-hidden />}
      <p className="text-lg font-semibold">{title}</p>
      {children && <div className="max-w-prose text-muted">{children}</div>}
      {action && <div className="mt-2 flex flex-wrap justify-center gap-3">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, title, onRetry }) {
  const t = useT();
  return (
    <Callout
      tone="bad"
      live
      title={title ?? t("common.loadError")}
      actions={
        onRetry && (
          <Button size="sm" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        )
      }
    >
      {humanizeError(error, t)}
    </Callout>
  );
}

/*
  Los tres estados de una lectura en un solo sitio:
  <QueryState query={useModels()} empty={(d) => !d.length && <EmptyState … />}>
    {(models) => …}
  </QueryState>
  Un fallo al refrescar no borra lo que ya se ve.
*/
export function QueryState({ query, empty, loadingLabel, children }) {
  if (query.data === undefined) {
    if (query.error) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
    return <Loading label={loadingLabel} />;
  }
  return empty?.(query.data) || children(query.data);
}

// value: 0-100, o null si no se sabe cuánto falta.
export function ProgressBar({ value, label, detail, hideLabel, className }) {
  const { lang } = useI18n();
  const known = typeof value === "number";
  const pct = known ? Math.min(100, Math.max(0, value)) : null;
  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      {!hideLabel && (
        <div className="flex justify-between gap-4 text-sm">
          <span>{label}</span>
          <span className="tabular text-muted">{detail ?? (known && formatPercent(pct, lang))}</span>
        </div>
      )}
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={known ? Math.round(pct) : undefined}
        className="h-2 overflow-hidden rounded-full bg-surface-2 ring-1 ring-inset ring-control"
      >
        <div
          className={cx("h-full rounded-full bg-accent-text", known ? "transition-[width]" : "w-1/3 animate-slide")}
          style={known ? { width: `${pct}%` } : undefined}
        />
      </div>
    </div>
  );
}

// Pasos de un proceso. steps: [{ id, label, state: "done"|"current"|"pending"|"skipped", detail? }]
export function Steps({ steps, label }) {
  const t = useT();
  return (
    <ol aria-label={label} className="flex flex-col gap-4">
      {steps.map((step, i) => (
        <li
          key={step.id}
          aria-current={step.state === "current" ? "step" : undefined}
          className={cx("flex items-start gap-3", step.state === "pending" && "text-muted")}
        >
          <span
            className={cx(
              "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold tabular",
              step.state === "done" && "bg-ok-soft text-ok",
              step.state === "current" && "bg-accent text-accent-on",
              step.state === "pending" && "border border-control",
            )}
          >
            {step.state === "done" ? <Check size={16} aria-label={t("domain.runStatus.done")} /> : i + 1}
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            <p className={cx(step.state === "current" && "font-semibold")}>{step.label}</p>
            {step.detail && <div className="mt-1.5">{step.detail}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}
