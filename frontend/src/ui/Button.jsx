import { forwardRef, useId } from "react";
import { Link } from "react-router";
import { Info, Loader2 } from "lucide-react";
import { useT } from "../i18n/index.jsx";
import { Tooltip } from "./Tooltip.jsx";
import { cx } from "./cx.js";

const VARIANTS = {
  // Una acción principal por pantalla o por diálogo, como mucho.
  primary: "bg-accent text-accent-on hover:bg-accent-hover",
  secondary: "border border-control bg-surface text-fg hover:bg-surface-2",
  ghost: "text-fg hover:bg-surface-2",
  danger: "border border-bad bg-surface text-bad hover:bg-bad-soft",
};
const SIZES = { md: "min-h-10 px-4 text-base", sm: "min-h-8 px-3 text-sm" };

function classes({ variant, size, inactive, className }) {
  return cx(
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-lg font-semibold transition-colors",
    VARIANTS[variant],
    SIZES[size],
    inactive && "cursor-not-allowed opacity-60",
    className,
  );
}

/*
  to      → enlace interno. href → enlace externo (se abre en el navegador).
  loading → no se puede pulsar y lleva indicador, pero conserva el foco.
  blocked → texto que explica por qué no se puede pulsar. El botón sigue recibiendo foco para
            que quien usa teclado o lector de pantalla se entere del motivo. Prefiérelo siempre
            a `disabled`: un botón apagado sin explicación no ayuda a nadie.
*/
export const Button = forwardRef(function Button({
  variant = "secondary",
  size = "md",
  icon: Icon,
  loading = false,
  blocked = null,
  to,
  href,
  className,
  children,
  onClick,
  disabled,
  type = "button",
  ...rest
}, ref) {
  const t = useT();
  const reasonId = useId();
  const cls = classes({ variant, size, inactive: blocked || disabled || loading, className });
  const iconSize = size === "sm" ? 15 : 17;
  const content = (
    <>
      {loading ? (
        <Loader2 size={iconSize} className="animate-spin" aria-hidden />
      ) : (
        Icon && <Icon size={iconSize} aria-hidden />
      )}
      {children}
    </>
  );

  if (to && !blocked && !loading) {
    return (
      <Link ref={ref} to={to} className={cls} onClick={onClick} {...rest}>
        {content}
      </Link>
    );
  }
  if (href) {
    return (
      <a ref={ref} href={href} target="_blank" rel="noreferrer" className={cls} {...rest}>
        {content}
        <span className="sr-only">({t("common.opensInBrowser")})</span>
      </a>
    );
  }
  const button = (
    <button
      ref={ref}
      type={type}
      className={cls}
      disabled={disabled}
      aria-disabled={blocked || loading ? true : undefined}
      aria-describedby={blocked ? reasonId : undefined}
      aria-busy={loading || undefined}
      onClick={blocked || loading ? (e) => e.preventDefault() : onClick}
      {...rest}
    >
      {content}
    </button>
  );
  if (!blocked) return button;
  return (
    <span className="inline-flex max-w-full flex-col items-start gap-1.5">
      {button}
      <span id={reasonId} className="flex items-start gap-1.5 text-sm text-muted">
        <Info size={15} className="mt-0.5 shrink-0" aria-hidden />
        {blocked}
      </span>
    </span>
  );
});

// Solo icono: `label` es obligatorio, y se enseña al pasar por encima o al enfocar.
export const IconButton = forwardRef(function IconButton(
  { icon: Icon, label, variant = "ghost", size = "md", className, ...rest },
  ref,
) {
  return (
    <Tooltip text={label}>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        className={cx(
          classes({ variant, size, inactive: rest.disabled, className }),
          size === "sm" ? "w-8 !px-0" : "w-10 !px-0",
        )}
        {...rest}
      >
        <Icon size={size === "sm" ? 16 : 18} aria-hidden />
      </button>
    </Tooltip>
  );
});

// Enlace dentro de un texto.
export function TextLink({ to, href, state, children, className }) {
  const t = useT();
  const cls = cx("font-semibold text-accent-text underline underline-offset-4 hover:no-underline", className);
  if (href) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className={cls}>
        {children}
        <span className="sr-only"> ({t("common.opensInBrowser")})</span>
      </a>
    );
  }
  return (
    <Link to={to} state={state} className={cls}>
      {children}
    </Link>
  );
}
