// Armazón de las tablas de Resultados que <DataTable> no cubre: filas agrupadas, que se abren o
// con una fila de casillas. Mismo aspecto que la común.
import { ChevronRight } from "lucide-react";
import { cx } from "../../ui/index.js";

export function TableFrame({ label, children }) {
  return (
    <div className="relative overflow-x-auto rounded-2xl border border-line bg-surface" tabIndex={0} role="region" aria-label={label}>
      <table className="w-full border-collapse text-left">
        <caption className="sr-only">{label}</caption>
        {children}
      </table>
    </div>
  );
}

export function Th({ right, className, ...rest }) {
  return (
    <th
      scope="col"
      className={cx("whitespace-nowrap px-4 py-3 text-sm font-semibold text-muted", right && "text-right", className)}
      {...rest}
    />
  );
}

export function Td({ right, rowHeader, className, ...rest }) {
  const Cell = rowHeader ? "th" : "td";
  return (
    <Cell
      scope={rowHeader ? "row" : undefined}
      className={cx("px-4 py-3 align-middle font-normal", right && "text-right tabular", className)}
      {...rest}
    />
  );
}

// Botón que abre o cierra lo que hay debajo de una fila.
export function RowToggle({ open, onToggle, controls, label, children }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      aria-label={label}
      onClick={onToggle}
      className="flex min-h-8 items-center gap-2 rounded-lg text-left font-semibold hover:underline"
    >
      <ChevronRight size={18} className={cx("shrink-0 text-muted transition-transform", open && "rotate-90")} aria-hidden />
      {children}
    </button>
  );
}
