import { Component, Suspense, lazy, useEffect, useState } from "react";
import {
  LayoutDashboard,
  Cpu,
  Boxes,
  PlayCircle,
  History as HistoryIcon,
  Settings,
  Compass,
  Activity,
  Server,
  Ruler,
  Puzzle,
} from "lucide-react";
import { api } from "./api";
import { useBenchmarkRun } from "./useBenchmarkRun";
import { ToastProvider } from "./components/toast.jsx";
import { Button, Spinner } from "./components/ui.jsx";
import { useT } from "./i18n/index.jsx";
import { useModules } from "./modules.jsx";
import { VIEW_MODULE } from "./lib/modules.js";
import { INITIAL_HEALTH, nextHealth, pollDelay } from "./lib/backendHealth.js";

// Vistas cargadas bajo demanda (code-splitting): el chunk pesado de recharts (gráficos de
// Historial/Benchmark) ya no entra en el bundle inicial → arranque más rápido de la app.
const GuideView = lazy(() => import("./views/GuideView.jsx"));
const Dashboard = lazy(() => import("./views/Dashboard.jsx"));
const EnginesView = lazy(() => import("./views/EnginesView.jsx"));
const ModelsView = lazy(() => import("./views/ModelsView.jsx"));
const BenchmarkView = lazy(() => import("./views/BenchmarkView.jsx"));
const ServeView = lazy(() => import("./views/ServeView.jsx"));
const QualityView = lazy(() => import("./views/QualityView.jsx"));
const HistoryView = lazy(() => import("./views/HistoryView.jsx"));
const ModulesView = lazy(() => import("./views/ModulesView.jsx"));
const SettingsView = lazy(() => import("./views/SettingsView.jsx"));

// Boundary para los chunks lazy: si un import() de vista falla (chunk no carga tras un
// deploy, throw en el módulo) mostramos un fallback en vez de tumbar toda la app a pantalla
// en blanco. key={active} en el uso lo resetea al cambiar de vista (reintenta la siguiente).
class ViewErrorBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error, info) {
    console.error("Failed to load view:", error, info);
  }
  render() {
    if (this.state.error) {
      const t = this.props.t;
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-slate-400">
          <p className="text-sm">{t("app.viewLoadError")}</p>
          <Button variant="ghost" size="sm" onClick={() => this.setState({ error: null })}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

const NAV_GROUPS = [
  {
    labelKey: "app.nav.start",
    items: [{ id: "guide", labelKey: "app.nav.guide", icon: Compass, View: GuideView }],
  },
  {
    labelKey: "app.nav.workflow",
    items: [
      { id: "dashboard", labelKey: "app.nav.dashboard", icon: LayoutDashboard, View: Dashboard },
      { id: "models", labelKey: "app.nav.models", icon: Boxes, View: ModelsView },
      { id: "engines", labelKey: "app.nav.engines", icon: Cpu, View: EnginesView },
      { id: "benchmark", labelKey: "app.nav.benchmark", icon: PlayCircle, View: BenchmarkView },
      { id: "serve", labelKey: "app.nav.serve", icon: Server, View: ServeView },
      { id: "quality", labelKey: "app.nav.quality", icon: Ruler, View: QualityView },
    ],
  },
  {
    labelKey: "app.nav.data",
    items: [
      { id: "history", labelKey: "app.nav.history", icon: HistoryIcon, View: HistoryView },
      { id: "modules", labelKey: "app.nav.modules", icon: Puzzle, View: ModulesView },
      { id: "settings", labelKey: "app.nav.settings", icon: Settings, View: SettingsView },
    ],
  },
];

const ALL_NAV = NAV_GROUPS.flatMap((g) => g.items);

// En vez de la vista: sin backend, sus ceros y sus listas vacías parecerían datos.
function Connecting({ offline, t }) {
  return (
    <div role="status" className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
      <Spinner className="text-indigo-400" />
      <p className="text-sm font-medium text-slate-200">{t("app.connecting.title")}</p>
      <p className="max-w-md text-xs text-slate-500">
        {offline ? t("app.connecting.offline") : t("app.connecting.body")}
      </p>
    </div>
  );
}

export default function App() {
  const t = useT();
  const [active, setActive] = useState(() => {
    return localStorage.getItem("inferbench:lastView") || "guide";
  });
  const [navPayload, setNavPayload] = useState(null);
  const [conn, setConn] = useState(INITIAL_HEALTH);
  const connected = conn.status === "ok";
  const health = { ...conn.info, status: conn.status };
  const [counts, setCounts] = useState({ history: 0, models: 0 });
  // Módulos activables: el estado vive en el backend (panel «Módulos»). `VIEW_MODULE` dice
  // de qué módulo depende cada vista; las que no aparecen ahí se ven siempre.
  const { modules, ready: modulesReady, isEnabled, refresh: refreshModules } = useModules();
  const viewOn = (id) => !VIEW_MODULE[id] || isEnabled(VIEW_MODULE[id]);
  // Estado del benchmark a nivel App: sobrevive al cambio de pestaña
  const benchmark = useBenchmarkRun(conn.epoch);

  const navGroups = NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((it) => viewOn(it.id)),
  })).filter((g) => g.items.length > 0);

  // Si apagan el módulo de la vista que se está viendo (desde aquí, otra ventana o un
  // cliente MCP), se va al panel, que es donde se puede volver a encender.
  useEffect(() => {
    if (!viewOn(active)) {
      setNavPayload({ blockedModule: VIEW_MODULE[active] });
      setActive("modules");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modules, active]);

  useEffect(() => {
    localStorage.setItem("inferbench:lastView", active);
  }, [active]);

  // Los atajos de otras vistas (Guía, Dashboard…) también pasan por aquí: sin esta
  // comprobación abrían una vista cuyo módulo está apagado.
  const navigate = (view, payload = null) => {
    if (!viewOn(view)) {
      setActive("modules");
      setNavPayload({ blockedModule: VIEW_MODULE[view] });
      return;
    }
    setActive(view);
    setNavPayload(payload);
  };

  useEffect(() => {
    let cancelled = false;
    let timer = null;
    let state = INITIAL_HEALTH;
    const tick = async () => {
      const info = await api.health().catch(() => null);
      if (cancelled) return;
      state = nextHealth(state, info);
      setConn(state);
      timer = setTimeout(tick, pollDelay(state));
    };
    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  // Al conectar no se espera al siguiente refresco de los módulos: la vista depende de ellos.
  useEffect(() => {
    if (conn.epoch) refreshModules();
  }, [conn.epoch, refreshModules]);

  // El sondeo no pregunta por el historial si su módulo está apagado: contestaría 503.
  const historyOn = isEnabled("history");
  useEffect(() => {
    if (!modulesReady || !connected) return undefined;
    let cancelled = false;
    const tick = async () => {
      const [hist, models] = await Promise.all([
        historyOn ? api.listHistory().catch(() => null) : [],
        api.listModels().catch(() => null),
      ]);
      if (cancelled) return;
      // Lo que falla conserva el último valor: un 0 parecería que no hay nada.
      setCounts((c) => ({
        history: hist?.length ?? c.history,
        models: models?.length ?? c.models,
      }));
    };
    tick();
    const id = setInterval(tick, 6000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [modulesReady, connected, historyOn]);

  // Una vista que depende de un módulo no se pinta hasta saber si está encendido: si no,
  // al recargar llamaría a rutas apagadas antes de que el efecto de arriba la saque.
  const waiting = !modulesReady && !!VIEW_MODULE[active];
  // `shown` y no `active`: entre que llega el estado y corre el efecto que redirige hay un
  // render, y en él no debe montarse la vista de un módulo apagado.
  const shown = viewOn(active) ? active : "modules";
  const Current = ALL_NAV.find((n) => n.id === shown)?.View || Dashboard;
  const dockerDown = connected && health.docker && health.docker.available === false;


  return (
    <ToastProvider>
      <div className="flex h-full flex-col bg-slate-950">
        {dockerDown && (
          <div className="flex items-center justify-between gap-4 border-b border-slate-800 bg-gradient-to-r from-slate-900/80 to-slate-900/50 px-6 py-1.5 text-xs text-slate-400">
            <span className="flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
              <span>
                <strong className="text-slate-300">{t("app.dockerUnavailable")}</strong> — {t("app.dockerHint")}
              </span>
            </span>
            <a
              href="https://docs.docker.com/get-docker/"
              target="_blank"
              rel="noreferrer"
              className="rounded border border-slate-700/80 px-2 py-0.5 hover:border-slate-500 hover:text-slate-200"
            >
              {t("app.installDocker")}
            </a>
          </div>
        )}
        <div className="flex flex-1 overflow-hidden">
          <aside className="flex w-60 flex-col border-r border-slate-800 bg-gradient-to-b from-slate-950 to-slate-950/80">
            <div className="border-b border-slate-800 px-5 py-5">
              <div className="flex items-center gap-2 text-xl font-semibold tracking-tight">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-amber-400 to-accent text-[#2A1402] shadow-lg shadow-orange-900/40">
                  <Activity size={14} />
                </div>
                Infer<span className="text-indigo-400">Bench</span>
              </div>
              <div className="mt-2 flex items-center gap-2 text-[10px] uppercase tracking-wider">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    health.status === "ok"
                      ? "bg-emerald-400 shadow shadow-emerald-500/50"
                      : health.status === "checking"
                      ? "bg-amber-400"
                      : "bg-rose-500"
                  }`}
                />
                <span className="text-slate-500">
                  {t("app.backendStatus")}{" "}
                  {connected ? `v${health.version}` : t(`app.connection.${health.status}`)}
                </span>
              </div>
            </div>

            <nav className="flex-1 overflow-y-auto p-2">
              {navGroups.map((group) => (
                <div key={group.labelKey} className="mb-3">
                  <div className="px-3 pb-1 pt-2 text-[9px] font-semibold uppercase tracking-[0.2em] text-slate-600">
                    {t(group.labelKey)}
                  </div>
                  {group.items.map(({ id, labelKey, icon: Icon }) => {
                    const isActive = active === id;
                    const isRunning = id === "benchmark" && benchmark.busy;
                    const badge =
                      id === "history" && counts.history > 0
                        ? counts.history
                        : id === "models" && counts.models > 0
                        ? counts.models
                        : null;
                    return (
                      <button
                        key={id}
                        onClick={() => navigate(id)}
                        aria-current={isActive ? "page" : undefined}
                        className={`group relative flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 ${
                          isActive
                            ? "bg-gradient-to-r from-indigo-500/15 to-transparent text-indigo-200"
                            : "text-slate-400 hover:bg-slate-800/40 hover:text-slate-100"
                        }`}
                      >
                        {isActive && (
                          <span className="absolute left-0 top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-r bg-indigo-400" />
                        )}
                        <Icon size={15} className={isActive ? "text-indigo-300" : ""} />
                        <span className="flex-1 text-left">{t(labelKey)}</span>
                        {isRunning && (
                          <span
                            className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400 shadow shadow-emerald-500/50"
                            title={t("app.benchmarkRunning")}
                          />
                        )}
                        {badge != null && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-mono ${
                              isActive
                                ? "bg-indigo-500/20 text-indigo-200"
                                : "bg-slate-800/60 text-slate-500"
                            }`}
                          >
                            {badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>

            <div className="border-t border-slate-800 px-4 py-3 text-[10px] text-slate-600">
              <div className="font-mono">localhost:7777</div>
              <div className="mt-0.5 truncate">
                {health.docker?.available ? t("app.docker", { version: health.docker.version }) : t("app.noDocker")}
              </div>
              <a
                href="https://fervon.dev"
                target="_blank"
                rel="noreferrer"
                className="mt-1.5 inline-block text-slate-500 transition hover:text-accent"
              >
                Forged red-hot · part of Fervon
              </a>
            </div>
          </aside>

          <main className="flex-1 overflow-y-auto bg-slate-950 text-slate-100">
            <ViewErrorBoundary key={`${active}:${conn.epoch}`} t={t}>
              <Suspense
                fallback={
                  <div className="flex h-full items-center justify-center text-slate-500">
                    <Spinner className="text-indigo-400" />
                  </div>
                }
              >
                {!connected ? (
                  <Connecting offline={conn.status === "offline"} t={t} />
                ) : waiting ? (
                  <div className="flex h-full items-center justify-center text-slate-500">
                    <Spinner className="text-indigo-400" />
                  </div>
                ) : (
                  <Current
                    dockerDown={dockerDown}
                    onNavigate={navigate}
                    navPayload={navPayload}
                    benchmark={benchmark}
                  />
                )}
              </Suspense>
            </ViewErrorBoundary>
          </main>
        </div>
      </div>
    </ToastProvider>
  );
}
