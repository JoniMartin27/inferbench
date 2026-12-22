import { useState } from "react";
import { Lock, Puzzle, CircleAlert } from "lucide-react";
import { humanizeError } from "../api";
import { PageHeader, Card, Badge, Button, Empty, Skeleton } from "../components/ui.jsx";
import { useToast } from "../components/toast.jsx";
import { useT } from "../i18n/index.jsx";
import { useModules } from "../modules.jsx";

// Panel de control: enciende y apaga cada módulo de InferBench. El estado vive en el
// backend; un módulo apagado deja de atender sus rutas (no solo se esconde su pestaña).
export default function ModulesView({ navPayload }) {
  const t = useT();
  const toast = useToast();
  const { modules, ready, refresh, setModule } = useModules();
  const [pending, setPending] = useState(null);

  // Nombre/descripcion traducidos; si la UI aún no conoce un módulo nuevo del backend,
  // cae al texto que manda el propio backend.
  const tr = (group, m, fallback) => {
    const key = `modules.${group}.${m.id}`;
    const text = t(key);
    return text === key ? fallback : text;
  };
  const name = (m) => tr("names", m, m.title);
  const nameOf = (id) => {
    const m = modules?.find((x) => x.id === id);
    return m ? name(m) : id;
  };

  const toggle = async (m) => {
    if (pending) return;
    setPending(m.id);
    try {
      const res = await setModule(m.id, !m.enabled);
      toast.success(t(m.enabled ? "modules.toast.disabled" : "modules.toast.enabled", { name: name(m) }));
      const others = res.changed.filter((id) => id !== m.id);
      if (others.length) {
        toast.info(t("modules.toast.alsoChanged", { names: others.map(nameOf).join(", ") }));
      }
    } catch (e) {
      const msg = e?.message || "";
      if (/^HTTP 409\b/.test(msg)) {
        // Ocupado: el backend contesta en inglés; aquí va el motivo en el idioma de la UI.
        const reason = t(`modules.busy.${m.id}`);
        toast.error(
          t("modules.toast.busy", { name: name(m) }) +
            (reason === `modules.busy.${m.id}` ? "" : ` ${reason}`),
        );
        refresh();
      } else if (/failed to fetch|networkerror|load failed/i.test(msg)) {
        toast.error(t("modules.toast.offline"));
      } else {
        toast.error(humanizeError(e, t, t("modules.toast.error")));
      }
    } finally {
      setPending(null);
    }
  };

  const core = modules?.filter((m) => m.core) || [];
  const features = modules?.filter((m) => !m.core) || [];
  // El aviso de «vista apagada» se retira en cuanto ese módulo vuelve a estar encendido.
  const blocked = modules?.find((m) => m.id === navPayload?.blockedModule && !m.enabled)?.id;

  return (
    <>
      <PageHeader title={t("modules.header.title")} subtitle={t("modules.header.subtitle")} />
      <div className="grid gap-6 p-8">
        {blocked && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-lg border border-amber-700/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
          >
            <CircleAlert size={15} className="shrink-0" />
            {t("modules.blocked", { name: nameOf(blocked) })}
          </div>
        )}

        <Card title={t("modules.features.title")} icon={Puzzle}>
          <p className="mb-4 text-xs text-slate-500">{t("modules.features.hint")}</p>
          {!modules && ready && (
            <Empty
              icon={CircleAlert}
              title={t("modules.offline.title")}
              body={t("modules.offline.body")}
              action={
                <Button variant="ghost" size="sm" onClick={refresh}>
                  {t("modules.offline.retry")}
                </Button>
              }
            />
          )}
          {!modules && !ready && (
            <div className="space-y-2">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          )}
          {modules && !features.length && <Empty icon={Puzzle} title={t("modules.empty")} />}
          <div className="space-y-2">
            {features.map((m) => (
              <ModuleRow
                key={m.id}
                m={m}
                title={name(m)}
                description={tr("desc", m, m.description)}
                highlighted={blocked === m.id}
                busyText={m.busy ? tr("busy", m, m.busy) : null}
                requiresText={
                  m.requires.length
                    ? t("modules.badge.requires", { names: m.requires.map(nameOf).join(", ") })
                    : null
                }
                routesLabel={t("modules.routes")}
                noRoutesLabel={t("modules.noRoutes")}
                busyLabel={t("modules.badge.busy")}
                disabled={m.enabled && !!m.busy}
                pending={pending != null}
                onToggle={() => toggle(m)}
              />
            ))}
          </div>
        </Card>

        <Card title={t("modules.core.title")} icon={Lock} variant="flat">
          <p className="mb-4 text-xs text-slate-500">{t("modules.core.hint")}</p>
          <div className="space-y-2">
            {core.map((m) => (
              <ModuleRow
                key={m.id}
                m={m}
                title={name(m)}
                description={tr("desc", m, m.description)}
                routesLabel={t("modules.routes")}
                noRoutesLabel={t("modules.noRoutes")}
                lockedLabel={t("modules.badge.alwaysOn")}
              />
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}

function ModuleRow({
  m,
  title,
  description,
  highlighted,
  busyText,
  requiresText,
  routesLabel,
  noRoutesLabel,
  busyLabel,
  lockedLabel,
  disabled,
  pending,
  onToggle,
}) {
  const busyId = busyText ? `module-busy-${m.id}` : undefined;
  return (
    <div
      data-module={m.id}
      className={`flex items-center justify-between gap-4 rounded-lg border px-4 py-3 ${
        highlighted ? "border-amber-600/60 bg-amber-500/5" : "border-slate-800 bg-slate-900/30"
      }`}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-slate-200">{title}</span>
          {requiresText && <Badge tone="slate">{requiresText}</Badge>}
          {busyText && (
            <Badge tone="amber" title={busyText}>
              {busyLabel}
            </Badge>
          )}
        </div>
        <div className="mt-0.5 text-xs text-slate-500">{description}</div>
        {busyText && (
          <div id={busyId} className="mt-1 text-xs text-amber-300/90">
            {busyText}
          </div>
        )}
        <div className="mt-1 break-words font-mono text-[11px] text-slate-500">
          {m.prefixes.length ? `${routesLabel}: ${m.prefixes.join("  ")}` : noRoutesLabel}
        </div>
      </div>
      {m.core ? (
        <Badge tone="slate" className="shrink-0">
          {lockedLabel}
        </Badge>
      ) : (
        <button
          type="button"
          role="switch"
          aria-checked={m.enabled}
          aria-label={title}
          aria-describedby={busyId}
          // Mientras hay un cambio en curso NO se usa `disabled`: el navegador soltaría el
          // foco del interruptor y con teclado no se podría volver a accionar.
          disabled={disabled}
          aria-disabled={pending || undefined}
          aria-busy={pending || undefined}
          onClick={pending ? undefined : onToggle}
          className={`relative h-6 w-11 shrink-0 rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 disabled:cursor-not-allowed disabled:opacity-50 ${
            pending ? "cursor-progress opacity-70" : ""
          } ${m.enabled ? "bg-indigo-500" : "bg-slate-700"}`}
        >
          <span
            className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
              m.enabled ? "left-[22px]" : "left-0.5"
            }`}
          />
        </button>
      )}
    </div>
  );
}
