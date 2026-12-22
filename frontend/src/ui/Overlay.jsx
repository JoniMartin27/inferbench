import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { AlertDialog, Dialog as RxDialog, Toast as RxToast } from "radix-ui";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useNavigate } from "react-router";
import { useT } from "../i18n/index.jsx";
import { humanizeError } from "../lib/errors.js";
import { Button, IconButton } from "./Button.jsx";
import { cx } from "./cx.js";

const OVERLAY = "fixed inset-0 z-40 animate-fade-in bg-overlay";
const PANEL =
  "fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-line bg-surface shadow-2xl";

// Radix devuelve el foco al botón que abrió el diálogo solo si es su Trigger. Aquí se abren
// por estado, así que se recuerda qué lo tenía.
function useReturnFocus(open) {
  const origin = useRef(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) origin.current = document.activeElement;
  wasOpen.current = open;
  return (event) => {
    event.preventDefault();
    if (origin.current?.isConnected) origin.current.focus();
  };
}

/*
  Diálogo. El foco entra, se queda y vuelve solo; Escape cierra.
  size: sm | md | lg. footer: botones. flush: el contenido llega a los bordes (listas).
*/
export function Dialog({ open, onOpenChange, title, description, size = "md", footer, flush, children }) {
  const t = useT();
  const returnFocus = useReturnFocus(open);
  return (
    <RxDialog.Root open={open} onOpenChange={onOpenChange}>
      <RxDialog.Portal>
        <RxDialog.Overlay className={OVERLAY} />
        <RxDialog.Content
          onOpenAutoFocus={(event) => {
            // Con el foco en «Cerrar» se abriría su tooltip, y el primer Escape solo lo quitaría.
            // Un campo con autoFocus tiene preferencia: con él, Radix no llega a avisar aquí.
            event.preventDefault();
            event.currentTarget.focus();
          }}
          onCloseAutoFocus={returnFocus}
          {...(description ? {} : { "aria-describedby": undefined })}
          className={cx(PANEL, { sm: "max-w-md", md: "max-w-xl", lg: "max-w-3xl" }[size])}
        >
          <div className="flex items-start justify-between gap-4 px-6 pb-4 pt-5">
            <div>
              <RxDialog.Title className="text-xl font-semibold">{title}</RxDialog.Title>
              {description && <RxDialog.Description className="mt-1 text-muted">{description}</RxDialog.Description>}
            </div>
            <RxDialog.Close asChild>
              <IconButton icon={X} label={t("common.close")} className="-mr-2 -mt-1" />
            </RxDialog.Close>
          </div>
          <div className={cx("min-h-0 flex-1 overflow-y-auto", flush ? "" : "px-6 pb-6")}>{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-3 border-t border-line px-6 py-4">{footer}</div>}
        </RxDialog.Content>
      </RxDialog.Portal>
    </RxDialog.Root>
  );
}

const ConfirmContext = createContext(null);

/*
  const confirm = useConfirm();
  if (await confirm({ title: "¿Borrar esta prueba?", body: "No se puede deshacer.", action: "Borrar prueba", danger: true })) …
  Obligatorio antes de borrar o de cortar algo en marcha. `action` es un verbo, nunca «Aceptar».
*/
export function ConfirmProvider({ children }) {
  const t = useT();
  const [request, setRequest] = useState(null);
  const resolver = useRef(null);
  const returnFocus = useReturnFocus(!!request);
  const confirm = useCallback(
    (options) =>
      new Promise((resolve) => {
        resolver.current?.(false);
        resolver.current = resolve;
        setRequest(options);
      }),
    [],
  );
  const answer = (value) => {
    resolver.current?.(value);
    resolver.current = null;
    setRequest(null);
  };
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <AlertDialog.Root open={!!request} onOpenChange={(open) => !open && answer(false)}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={OVERLAY} />
          <AlertDialog.Content onCloseAutoFocus={returnFocus} className={cx(PANEL, "max-w-md gap-2 p-6")}>
            <AlertDialog.Title className="text-xl font-semibold">{request?.title}</AlertDialog.Title>
            <AlertDialog.Description className="text-muted">{request?.body}</AlertDialog.Description>
            <div className="mt-4 flex flex-wrap justify-end gap-3">
              {/* El foco empieza en Cancelar: Intro por inercia no borra nada. */}
              <AlertDialog.Cancel asChild>
                <Button>{request?.cancel ?? t("common.cancel")}</Button>
              </AlertDialog.Cancel>
              <Button variant={request?.danger ? "danger" : "primary"} onClick={() => answer(true)}>
                {request?.action}
              </Button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </ConfirmContext.Provider>
  );
}

export const useConfirm = () => useContext(ConfirmContext);

const ToastContext = createContext(null);
const TOAST = {
  ok: { icon: CheckCircle2, color: "text-ok" },
  bad: { icon: AlertCircle, color: "text-bad" },
  neutral: { icon: Info, color: "text-muted" },
};

/*
  const toast = useToast();
  toast.ok("Clave guardada");
  toast.error(err);                      // traduce el error del backend
  toast.ok("Prueba terminada", { action: { label: "Ver resultado", to: "/results/ab12" } });
  Para confirmar algo que ya se ha hecho. Un error de un formulario se enseña en el formulario.
*/
export function ToastProvider({ children }) {
  const t = useT();
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const nextId = useRef(0);
  const tRef = useRef(t);
  tRef.current = t;

  const push = useCallback((tone, text, { action } = {}) => {
    const id = nextId.current++;
    setItems((all) => [...all.slice(-3), { id, tone, text, action, open: true }]);
  }, []);
  const close = (id) => setItems((all) => all.filter((i) => i.id !== id));

  const value = useMemo(
    () => ({
      ok: (text, opts) => push("ok", text, opts),
      info: (text, opts) => push("neutral", text, opts),
      error: (err, opts) =>
        push("bad", typeof err === "string" ? err : humanizeError(err, tRef.current), opts),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={value}>
      <RxToast.Provider label={t("common.notifications")} swipeDirection="right">
        {children}
        {items.map(({ id, tone, text, action }) => {
          const { icon: Icon, color } = TOAST[tone];
          return (
            <RxToast.Root
              key={id}
              // Un error, o un aviso con acción, no desaparece antes de poder leerlo.
              duration={tone === "bad" || action ? 15000 : 5000}
              type={tone === "bad" ? "foreground" : "background"}
              onOpenChange={(open) => !open && close(id)}
              className="flex animate-rise-in items-start gap-3 rounded-xl border border-line bg-surface p-4 shadow-xl"
            >
              <Icon size={20} className={cx("mt-0.5 shrink-0", color)} aria-hidden />
              <div className="min-w-0 flex-1">
                <RxToast.Description className="break-words">{text}</RxToast.Description>
                {action && (
                  <RxToast.Action asChild altText={action.label}>
                    <Button size="sm" className="mt-2" onClick={() => (action.to ? navigate(action.to) : action.onClick())}>
                      {action.label}
                    </Button>
                  </RxToast.Action>
                )}
              </div>
              <RxToast.Close
                aria-label={t("common.closeNotification")}
                className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:text-fg"
              >
                <X size={16} aria-hidden />
              </RxToast.Close>
            </RxToast.Root>
          );
        })}
        {/* Arriba en el centro: a la derecha taparía las acciones de la página, y abajo, el chat. */}
        <RxToast.Viewport className="fixed left-1/2 top-4 z-50 flex w-96 max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col gap-3" />
      </RxToast.Provider>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
