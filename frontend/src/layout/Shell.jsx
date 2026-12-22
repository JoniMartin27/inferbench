// Armazón: navegación a la izquierda, página en el centro y lo que está en marcha abajo.
import { Component, Suspense, useEffect, useRef, useState } from "react";
import { Outlet, useLocation, useNavigationType } from "react-router";
import { Dialog as RxDialog } from "radix-ui";
import { Menu, Power, X } from "lucide-react";
import { useT } from "../i18n/index.jsx";
import { moduleForPath } from "../lib/modules.js";
import { useConnection } from "../state/connection.jsx";
import { useModules } from "../state/modules.jsx";
import { Button, Callout, EmptyState, IconButton, Loading, Page, useToast } from "../ui/index.js";
import { ActivityDock, ActivityToasts } from "./Activity.jsx";
import { Brand, Navigation } from "./Sidebar.jsx";

function MobileBar() {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <header className="flex items-center justify-between border-b border-line bg-surface px-4 py-2 lg:hidden">
      <Brand />
      <RxDialog.Root open={open} onOpenChange={setOpen}>
        <RxDialog.Trigger asChild>
          <IconButton icon={Menu} label={t("shell.openMenu")} />
        </RxDialog.Trigger>
        <RxDialog.Portal>
          <RxDialog.Overlay className="fixed inset-0 z-40 animate-fade-in bg-overlay" />
          <RxDialog.Content
            aria-describedby={undefined}
            className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] animate-fade-in flex-col gap-6 overflow-y-auto bg-surface p-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <RxDialog.Title asChild>
                <div>
                  <Brand />
                </div>
              </RxDialog.Title>
              <RxDialog.Close asChild>
                <IconButton icon={X} label={t("shell.closeMenu")} />
              </RxDialog.Close>
            </div>
            <Navigation onNavigate={() => setOpen(false)} />
          </RxDialog.Content>
        </RxDialog.Portal>
      </RxDialog.Root>
    </header>
  );
}

// Un fallo al pintar una página no se lleva por delante la app.
class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return <Crash error={error} onRetry={() => this.setState({ error: null })} />;
  }
}

function Crash({ error, onRetry }) {
  const t = useT();
  return (
    <Page title={t("shell.crash.title")} lead={t("shell.crash.body")}>
      <Callout tone="bad" title={t("common.technicalDetail")} actions={<Button onClick={onRetry}>{t("common.retry")}</Button>}>
        {String(error?.message || error)}
      </Callout>
    </Page>
  );
}

// Primer arranque: el backend tarda unos segundos en contestar.
function Connecting() {
  const t = useT();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), 20_000);
    return () => clearTimeout(id);
  }, []);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
      <h1 className="text-2xl font-semibold">{t(slow ? "shell.connecting.offlineTitle" : "shell.connecting.title")}</h1>
      <Loading label={t(slow ? "shell.connecting.offlineBody" : "shell.connecting.body")} className="py-2" />
    </div>
  );
}

// Una función apagada se dice donde se busca, con el botón para encenderla.
export function ModuleOff({ id }) {
  const t = useT();
  const toast = useToast();
  const { setModule } = useModules();
  const [busy, setBusy] = useState(false);
  const name = t(`domain.module.name.${id}`);
  const enable = async () => {
    setBusy(true);
    try {
      await setModule(id, true);
      toast.ok(t("shell.moduleOff.enabled", { name }));
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };
  return (
    <EmptyState
      icon={Power}
      title={t("shell.moduleOff.title", { name })}
      action={
        <Button variant="primary" loading={busy} onClick={enable}>
          {t("shell.moduleOff.enable", { name })}
        </Button>
      }
    >
      <p>{t(`domain.module.desc.${id}`)}</p>
      <p className="mt-1">{t("shell.moduleOff.body")}</p>
    </EmptyState>
  );
}

function CurrentPage() {
  const t = useT();
  const { pathname } = useLocation();
  const { epoch } = useConnection();
  const { isEnabled } = useModules();
  if (!epoch) return <Connecting />;
  const moduleId = moduleForPath(pathname);
  if (moduleId && !isEnabled(moduleId)) {
    return (
      <Page title={t(`domain.module.name.${moduleId}`)}>
        <ModuleOff id={moduleId} />
      </Page>
    );
  }
  return <Outlet />;
}

export function Shell() {
  const t = useT();
  const { pathname, search, state } = useLocation();
  const { status, epoch } = useConnection();
  const main = useRef(null);
  const back = useNavigationType() === "POP" || !!state?.restoreScroll;
  const address = pathname + search;
  const current = useRef(address);
  current.current = address;
  const positions = useRef(new Map());

  // Una página nueva empieza arriba; al volver a una lista, se sigue donde se dejó.
  useEffect(() => {
    const top = back ? positions.current.get(current.current) ?? 0 : 0;
    main.current?.scrollTo(0, top);
    const id = requestAnimationFrame(() => main.current?.scrollTo(0, top)); // ya con su contenido
    return () => cancelAnimationFrame(id);
  }, [pathname]);

  return (
    <div className="flex h-full">
      {/* Un enlace a #main cambiaría de página: la ruta vive en el hash. */}
      <button
        type="button"
        onClick={() => main.current?.focus()}
        className="sr-only z-50 rounded-lg bg-accent px-4 py-2 font-semibold text-accent-on focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        {t("shell.skip")}
      </button>
      <aside className="hidden w-56 shrink-0 flex-col gap-8 overflow-y-auto border-r border-line bg-surface px-3 py-5 lg:flex">
        <div className="px-3">
          <Brand />
        </div>
        <Navigation />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <MobileBar />
        {epoch > 0 && status === "offline" && (
          <div role="alert" className="border-b border-line bg-warn-soft px-6 py-3 lg:px-10">
            <span className="font-semibold">{t("shell.connecting.offlineTitle")}.</span>{" "}
            {t("shell.connecting.offlineBody")}
          </div>
        )}
        <main
          ref={main}
          tabIndex={-1}
          onScroll={(e) => positions.current.set(current.current, e.currentTarget.scrollTop)}
          className="relative min-h-0 flex-1 overflow-y-auto"
        >
          <ErrorBoundary key={pathname}>
            <Suspense fallback={<Loading className="px-10" />}>
              <CurrentPage />
            </Suspense>
          </ErrorBoundary>
        </main>
        <ActivityDock />
        <ActivityToasts />
      </div>
    </div>
  );
}
