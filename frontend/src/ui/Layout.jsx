// Estructura de página. Toda página es <Page> con <Section> dentro, siempre en este orden:
// título, para qué sirve, acción principal, contenido.
import { useEffect, useId, useRef } from "react";
import { NavLink, useLocation } from "react-router";
import { Collapsible } from "radix-ui";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { useT } from "../i18n/index.jsx";
import { TextLink } from "./Button.jsx";
import { cx } from "./cx.js";

/*
  title   → h1 y título de la ventana. lead → una frase: qué se consigue aquí.
  actions → como mucho una principal y una secundaria. back → { to, label }: devuelve
  la lista al punto en que se dejó.
  tabs    → [{ to, label, end? }]: subpáginas, cada una con su dirección.
*/
export function Page({ title, lead, actions, back, tabs, children }) {
  const t = useT();
  const heading = useRef(null);
  const { key, pathname } = useLocation();
  useEffect(() => {
    document.title = `${title} · InferBench`;
  }, [title]);
  // Al cambiar de página, el lector de pantalla empieza por el título. Al abrir la app, no
  // (la primera entrada del historial se llama «default»). Solo si cambia la ruta: un filtro que
  // se guarda en la dirección no puede quitarle el foco al buscador en cada letra.
  useEffect(() => {
    if (key !== "default") heading.current?.focus({ preventScroll: true });
  }, [pathname]);
  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-6 py-8 lg:px-10">
      <header className="flex flex-col gap-5">
        {back && (
          <TextLink to={back.to} state={{ restoreScroll: true }} className="flex w-fit items-center gap-1.5 text-sm">
            <ArrowLeft size={16} aria-hidden />
            {back.label}
          </TextLink>
        )}
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
          <div className="min-w-0 max-w-prose">
            <h1 ref={heading} tabIndex={-1} className="text-3xl font-semibold tracking-tight">
              {title}
            </h1>
            {lead && <p className="mt-2 text-lg text-muted">{lead}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-start gap-3">{actions}</div>}
        </div>
        {tabs && (
          <nav aria-label={t("common.tabsLabel", { page: title })} className="border-b border-line">
            <ul className="-mb-px flex flex-wrap gap-6">
              {tabs.map((tab) => (
                <li key={tab.to}>
                  <NavLink
                    to={tab.to}
                    end={tab.end ?? true}
                    className={({ isActive }) =>
                      cx(
                        "flex min-h-11 items-center border-b-2 font-semibold",
                        isActive ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg",
                      )
                    }
                  >
                    {tab.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </header>
      {children}
    </div>
  );
}

export function Section({ title, description, actions, className, children }) {
  const id = useId();
  return (
    <section aria-labelledby={title ? id : undefined} className={cx("flex flex-col gap-4", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div className="min-w-0 max-w-prose">
            <h2 id={id} className="text-xl font-semibold">
              {title}
            </h2>
            {description && <p className="mt-1 text-muted">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

// Superficie que agrupa. No se anidan: dentro de una tarjeta se separa con espacio o líneas.
export function Card({ as: Tag = "div", padded = true, className, children, ...rest }) {
  return (
    <Tag className={cx("rounded-2xl border border-line bg-surface", padded && "p-5", className)} {...rest}>
      {children}
    </Tag>
  );
}

// Contenido secundario plegado. `summary`: qué hay puesto, visible sin abrirlo.
export function Disclosure({ title, summary, defaultOpen = false, open, onOpenChange, children, className }) {
  return (
    <Collapsible.Root defaultOpen={defaultOpen} open={open} onOpenChange={onOpenChange} className={className}>
      <Collapsible.Trigger className="group flex min-h-10 w-full items-center gap-2 rounded-lg text-left font-semibold">
        <ChevronRight
          size={18}
          className="shrink-0 text-muted transition-transform group-data-[state=open]:rotate-90"
          aria-hidden
        />
        <span className="flex min-w-0 flex-col sm:flex-row sm:gap-2">
          <span className="sm:shrink-0">{title}</span>
          {summary && <span className="font-normal text-muted sm:truncate">{summary}</span>}
        </span>
      </Collapsible.Trigger>
      <Collapsible.Content className="pb-2 pl-[26px] pt-3">{children}</Collapsible.Content>
    </Collapsible.Root>
  );
}
