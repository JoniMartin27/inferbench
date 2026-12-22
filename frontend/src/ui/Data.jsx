// Enseñar datos: etiquetas, cifras, tablas, código.
import { Children, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Check, Copy } from "lucide-react";
import { useT } from "../i18n/index.jsx";
import { Button, IconButton } from "./Button.jsx";
import { useToast } from "./Overlay.jsx";
import { Term } from "./Term.jsx";
import { cx } from "./cx.js";

const BADGE_TONES = {
  neutral: "bg-surface-2 text-fg",
  accent: "bg-accent-soft text-accent-text",
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  bad: "bg-bad-soft text-bad",
};

// Etiqueta corta. El color acompaña al texto, nunca lo sustituye.
export function Badge({ tone = "neutral", icon: Icon, children, className }) {
  return (
    <span
      className={cx(
        "inline-flex w-fit items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-0.5 text-sm font-semibold",
        BADGE_TONES[tone],
        className,
      )}
    >
      {Icon && <Icon size={14} aria-hidden />}
      {children}
    </span>
  );
}

// Fila de cifras. Cada una: <Stat label={<Term k="speed" />} value="87 tok/s" hint="±2" />
export function StatRow({ children, className }) {
  return (
    <dl className={cx("grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-x-8 gap-y-5", className)}>{children}</dl>
  );
}

export function Stat({ label, value, hint }) {
  return (
    <div>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="mt-0.5 text-2xl font-semibold tabular">{value}</dd>
      {hint && <dd className="text-sm text-muted">{hint}</dd>}
    </div>
  );
}

// Pares nombre-valor. items: [{ label, value }] (los null se omiten).
export function Facts({ items, className }) {
  return (
    <dl className={cx("grid grid-cols-1 gap-x-8 sm:grid-cols-2", className)}>
      {items.filter(Boolean).map(({ key, label, value }, i) => (
        <div key={key ?? (typeof label === "string" ? label : i)} className="flex justify-between gap-6 border-b border-line py-2.5">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 break-words text-right font-medium tabular">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/*
  Tabla. `caption` es obligatorio (lo lee el lector de pantalla; se ve con showCaption).
  columns: [{ key, header, render(row), sort?(row) → valor, descFirst?, align?: "right", term?, className?, rowHeader? }]
    rowHeader: la columna que da nombre a la fila (una). term: entrada del glosario que explica
    la cabecera. descFirst: el primer clic ordena de mayor a menor (cifras).
  initialSort: { key, desc }. `rowKey(row)`. `rowClass(row)`.
*/
export function DataTable({ caption, showCaption, columns, rows, rowKey, rowClass, initialSort = null, className }) {
  const t = useT();
  const [sort, setSort] = useState(initialSort);
  const sorted = useMemo(() => {
    const column = sort && columns.find((c) => c.key === sort.key);
    if (!column?.sort) return rows;
    const direction = sort.desc ? -1 : 1;
    return [...rows].sort((a, b) => {
      const [x, y] = [column.sort(a), column.sort(b)];
      // Sin dato, siempre al final, se ordene como se ordene.
      if (x == null || y == null) return (x == null) - (y == null);
      return (typeof x === "string" ? x.localeCompare(y) : x - y) * direction;
    });
  }, [rows, sort, columns]);

  return (
    // El contenedor con scroll se puede recorrer con el teclado. `relative`: sin él, los textos solo
    // para lector de pantalla ensanchan la página entera.
    <div className={cx("relative overflow-x-auto rounded-2xl border border-line bg-surface", className)} tabIndex={0} role="region" aria-label={caption}>
      <table className="w-full border-collapse text-left">
        <caption className={showCaption ? "px-4 pb-2 pt-4 text-left font-semibold" : "sr-only"}>{caption}</caption>
        <thead>
          <tr className="border-b border-line">
            {columns.map((c) => {
              const active = sort?.key === c.key;
              const Icon = !active ? ArrowUpDown : sort.desc ? ArrowDown : ArrowUp;
              return (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={active ? (sort.desc ? "descending" : "ascending") : undefined}
                  className={cx("whitespace-nowrap px-4 py-3 text-sm font-semibold text-muted", c.align === "right" && "text-right")}
                >
                  <span className={cx("inline-flex items-center gap-1.5", active && "text-fg")}>
                    {c.term && <Term k={c.term}>{c.header}</Term>}
                    {c.sort ? (
                      <button
                        type="button"
                        onClick={() => setSort({ key: c.key, desc: active ? !sort.desc : !!c.descFirst })}
                        aria-label={c.term ? t("common.sortBy", { column: c.header }) : undefined}
                        className="inline-flex min-h-6 min-w-6 items-center justify-center gap-1.5 rounded hover:text-fg"
                      >
                        {!c.term && c.header}
                        <Icon size={14} aria-hidden />
                        {!c.term && <span className="sr-only">({t("common.sort")})</span>}
                      </button>
                    ) : (
                      !c.term && c.header
                    )}
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr key={rowKey(row)} className={cx("border-b border-line last:border-0", rowClass?.(row))}>
              {columns.map((c) => {
                const Cell = c.rowHeader ? "th" : "td";
                return (
                  <Cell
                    key={c.key}
                    scope={c.rowHeader ? "row" : undefined}
                    className={cx("px-4 py-3 align-middle font-normal", c.align === "right" && "text-right tabular", c.className)}
                  >
                    {c.render(row)}
                  </Cell>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function useCopy(text) {
  const t = useT();
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      toast.error(t("common.copyFailed"));
    }
  };
  return { copied, copy };
}

// label: qué se copia («Copiar dirección»). iconOnly: junto a un dato corto.
export function CopyButton({ text, label, iconOnly, size = "sm" }) {
  const t = useT();
  const { copied, copy } = useCopy(text);
  const icon = copied ? Check : Copy;
  const status = (
    <span role="status" className="sr-only">
      {copied ? t("common.copied") : ""}
    </span>
  );
  if (iconOnly) {
    return (
      <>
        <IconButton size={size} icon={icon} label={label} onClick={copy} />
        {status}
      </>
    );
  }
  return (
    <>
      <Button size={size} icon={icon} onClick={copy}>
        {copied ? t("common.copied") : label ?? t("common.copy")}
      </Button>
      {status}
    </>
  );
}

// Texto técnico tal cual: configuración, registros, respuesta del modelo.
export function CodeBlock({ children, label, wrap = true, maxHeight = "max-h-96", className }) {
  return (
    <pre
      tabIndex={0}
      aria-label={label}
      className={cx(
        "overflow-auto rounded-xl border border-line bg-bg p-4 font-mono text-sm",
        wrap && "whitespace-pre-wrap break-words",
        maxHeight,
        className,
      )}
    >
      {children}
    </pre>
  );
}

// Datos cortos en una línea, separados por «·». Los hijos vacíos (null, false) no dejan hueco.
export function Meta({ children, className }) {
  return (
    <span className={cx("inline-flex flex-wrap items-baseline gap-x-2 text-muted", className)}>
      {Children.toArray(children).map((child, i, all) => (
        <span key={i} className="inline-flex gap-x-2">
          <span>{child}</span>
          {i < all.length - 1 && <span aria-hidden>·</span>}
        </span>
      ))}
    </span>
  );
}

// Identificadores, rutas y nombres de versión.
export function Mono({ children, className }) {
  return <span className={cx("font-mono text-[0.92em]", className)}>{children}</span>;
}
