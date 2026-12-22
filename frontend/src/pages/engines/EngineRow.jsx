// Un motor: qué es, en qué estado está y la única acción que toca.
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Download,
  Image,
  KeyRound,
  Loader2,
  Play,
  ScrollText,
  Square,
  XCircle,
} from "lucide-react";
import { api } from "../../api/client.js";
import { useI18n } from "../../i18n/index.jsx";
import { isCloud } from "../../lib/domain.js";
import { explainError, stopDependencies } from "../../lib/engineStart.js";
import { enginePort, engineStatus } from "../../lib/engineStatus.js";
import { useBenchmark } from "../../state/benchmark.jsx";
import { useInstalls } from "../../state/installs.jsx";
import { useModules } from "../../state/modules.jsx";
import { keys } from "../../state/queries.js";
import { useServe } from "../../state/serve.js";
import { Badge, Button, Callout, ProgressBar, useConfirm, useToast } from "../../ui/index.js";

const ICONS = { ok: CheckCircle2, warn: AlertTriangle, bad: XCircle, neutral: CircleDashed, accent: Loader2 };

export function EngineRow({ engine, keysOn, keySaved, onStart, onLogs }) {
  const { t } = useI18n();
  const { installing, install } = useInstalls();
  const toast = useToast();
  const confirm = useConfirm();
  const client = useQueryClient();
  const benchmark = useBenchmark();
  const serve = useServe();
  const { isEnabled } = useModules();
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState(null);
  const asking = useRef(false);
  const row = useRef(null);
  const acted = useRef(false);

  const { id, name } = engine.meta;
  const progress = installing[id] ?? null;
  const status = engineStatus(engine, { installing: progress, keySaved, keysOn });
  const port = enginePort(engine);
  const hint = t(`engines.status.${status.key}.hint`);
  const usedByServe = status.action === "stop" && serve.status?.engine === id && serve.status.served;
  const label = (action) => t("engines.actionFor", { action: t(`engines.action.${action}`), engine: name });

  // Al instalar o detener, el botón pulsado se cambia por otro: el foco se queda en la fila.
  useEffect(() => {
    if (acted.current && document.activeElement === document.body) row.current?.focus();
  }, [status.key, status.action]);

  const doInstall = async () => {
    acted.current = true;
    setError(null);
    try {
      await install(id);
      toast.ok(t("engines.installed", { engine: name }));
    } catch (e) {
      const title = t("engines.installFailed", { engine: name });
      setError({ title, ...explainError(e, t, t("engines.installFailedHint")) });
    }
  };

  const doStop = async () => {
    // Sin `loading` hasta confirmar: un botón deshabilitado pierde el foco y el diálogo no
    // tendría adónde devolverlo.
    if (asking.current) return;
    asking.current = true;
    setError(null);
    try {
      // Se pregunta en el momento: otra ventana o un cliente MCP pueden haber lanzado algo.
      const [active, served] = await Promise.all([
        isEnabled("benchmark") ? api.activeBenchmarks().catch(() => null) : null,
        isEnabled("serve") ? api.serveStatus().catch(() => null) : null,
      ]);
      const depends = stopDependencies(id, { active, serve: served, config: benchmark.config });
      const accepted =
        !depends.length ||
        (await confirm({
          title: t("engines.stop.title", { engine: name }),
          body: depends.map((d) => t(`engines.stop.${d}`)).join(" "),
          action: t("engines.stop.action"),
          danger: true,
        }));
      if (!accepted) return;
      acted.current = true;
      setStopping(true);
      await api.stopEngine(id);
      toast.ok(t("engines.stopped", { engine: name }));
      await client.invalidateQueries({ queryKey: keys.engines });
    } catch (e) {
      const { text, detail } = explainError(e, t, t("errors.generic"));
      toast.error(detail ? `${text} ${t("common.technicalDetail")}: ${detail}` : text);
    } finally {
      asking.current = false;
      setStopping(false);
    }
  };

  const actions = {
    install: (
      <Button icon={Download} onClick={doInstall} aria-label={label("install")}>
        {t("engines.action.install")}
      </Button>
    ),
    start: (
      <Button icon={Play} onClick={() => onStart()} aria-label={label("start")}>
        {t("engines.action.start")}
      </Button>
    ),
    stop: (
      <Button icon={Square} loading={stopping} onClick={doStop} aria-label={label("stop")}>
        {t("engines.action.stop")}
      </Button>
    ),
    getProgram: (
      <Button href={status.installUrl} aria-label={label("getProgram")}>
        {t("engines.action.getProgram")}
      </Button>
    ),
    use: isEnabled("serve") && (
      <Button icon={Image} to="/use" aria-label={label("use")}>
        {t("engines.action.use")}
      </Button>
    ),
    key: (
      <Button icon={KeyRound} to="/settings/keys" aria-label={label("key")}>
        {t("engines.action.key")}
      </Button>
    ),
  };

  return (
    <li ref={row} tabIndex={-1} aria-label={name} className="flex flex-col gap-3 px-5 py-4 focus-visible:-outline-offset-2">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="text-lg font-semibold">{name}</h3>
            <Badge tone={status.tone} icon={ICONS[status.tone]}>
              {t(`engines.status.${status.key}.label`)}
            </Badge>
          </div>
          <p className="mt-1 text-muted">{t(`domain.engine.desc.${id}`)}</p>
          {hint && <p className="mt-1 text-sm">{hint}</p>}
          {port && (
            <p className="mt-1 text-sm">
              {t("engines.port")}: {port}
            </p>
          )}
          {id === "stablediffusion" && status.action === "use" && (
            <p className="mt-1 text-sm">{t("engines.imageNote")}</p>
          )}
          {usedByServe && <p className="mt-1 text-sm">{t("engines.usedByServe")}</p>}
          {status.detail && (
            <p className="mt-1 break-words text-sm text-muted">
              {t("common.technicalDetail")}: {status.detail}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {status.secondary === "useDocker" && (
            <Button variant="ghost" onClick={() => onStart("docker")} aria-label={label("useDocker")}>
              {t("engines.action.useDocker")}
            </Button>
          )}
          {status.secondary === "manageKey" && (
            <Button variant="ghost" to="/settings/keys" aria-label={label("manageKey")}>
              {t("engines.action.manageKey")}
            </Button>
          )}
          {!isCloud(id) && (
            <Button variant="ghost" icon={ScrollText} onClick={onLogs} aria-label={label("logs")}>
              {t("engines.action.logs")}
            </Button>
          )}
          {status.action && actions[status.action]}
        </div>
      </div>
      {progress && (
        <ProgressBar
          label={t("engines.installProgress.label", { engine: name })}
          value={progress.phase === "download" ? progress.pct : null}
          detail={t(`engines.installProgress.${progress.phase ?? "lookup"}`)}
        />
      )}
      {progress && (
        <p role="status" className="sr-only">
          {t(`engines.installProgress.${progress.phase ?? "lookup"}`)}
        </p>
      )}
      {error && (
        <Callout tone="bad" live title={error.title}>
          <p>{error.text}</p>
          {error.detail && (
            <p className="mt-1 break-words text-sm">
              {t("common.technicalDetail")}: {error.detail}
            </p>
          )}
        </Callout>
      )}
    </li>
  );
}
