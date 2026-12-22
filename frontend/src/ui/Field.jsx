// Controles de formulario. Todos llevan su etiqueta visible, su ayuda ligada con
// aria-describedby y su error con aria-invalid.
import { createContext, useContext, useId, useState } from "react";
import { Checkbox as RxCheckbox, RadioGroup, Switch as RxSwitch } from "radix-ui";
import { AlertCircle, Check, ChevronDown, Eye, EyeOff, Search, X } from "lucide-react";
import { useT } from "../i18n/index.jsx";
import { Term } from "./Term.jsx";
import { cx } from "./cx.js";

const FieldContext = createContext({});

const CONTROL =
  "w-full rounded-lg border border-control bg-surface text-base text-fg placeholder:text-muted " +
  "disabled:cursor-not-allowed disabled:opacity-60 aria-[invalid=true]:border-bad";

/*
  <Field label="Nombre" help="…" error={…}><TextInput value onChange /></Field>
  term     → la etiqueta se explica al pulsarla (entrada del glosario).
  optional → añade «opcional». Lo obligatorio no se marca.
  Para grupos de opciones (RadioCards, casillas) usa <FieldGroup>, no <Field>.
*/
export function Field({ label, help, error, term, optional, className, children }) {
  const t = useT();
  const id = useId();
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy = [help && helpId, error && errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <div className="flex items-baseline gap-2">
        <label htmlFor={id} className="text-sm font-semibold">
          {label}
        </label>
        {optional && <span className="text-sm text-muted">({t("common.optional")})</span>}
        {term && (
          <Term k={term} className="ml-auto text-sm text-muted">
            {t("common.learnMore")}
          </Term>
        )}
      </div>
      <FieldContext.Provider value={{ id, describedBy, invalid: !!error }}>{children}</FieldContext.Provider>
      {help && (
        <p id={helpId} className="text-sm text-muted">
          {help}
        </p>
      )}
      <FieldError id={errorId}>{error}</FieldError>
    </div>
  );
}

function FieldError({ id, children }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="flex items-start gap-1.5 text-sm text-bad">
      <AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden />
      {children}
    </p>
  );
}

// Grupo de opciones con un título común.
export function FieldGroup({ label, help, error, term, hideLabel, className, children }) {
  const t = useT();
  const id = useId();
  return (
    <fieldset
      aria-describedby={help ? `${id}-help` : undefined}
      className={cx("flex min-w-0 flex-col gap-2", className)}
    >
      <legend className={cx("mb-1.5 text-sm font-semibold", hideLabel && "sr-only")}>{label}</legend>
      {(help || term) && (
        <p id={`${id}-help`} className="-mt-1.5 text-sm text-muted">
          {help} {term && <Term k={term}>{t("common.learnMore")}</Term>}
        </p>
      )}
      {children}
      <FieldError>{error}</FieldError>
    </fieldset>
  );
}

function useControl() {
  const { id, describedBy, invalid } = useContext(FieldContext);
  return { id, "aria-describedby": describedBy, "aria-invalid": invalid || undefined };
}

// onChange recibe el valor, no el evento.
export function TextInput({ onChange, className, mono, ...rest }) {
  return (
    <input
      type="text"
      autoComplete="off"
      spellCheck={false}
      {...useControl()}
      className={cx(CONTROL, "h-10 px-3", mono && "font-mono text-sm", className)}
      onChange={(e) => onChange?.(e.target.value)}
      {...rest}
    />
  );
}

export function NumberInput(props) {
  return <TextInput type="number" inputMode="decimal" className="tabular" {...props} />;
}

export function PasswordInput(props) {
  const t = useT();
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return (
    <div className="relative">
      <TextInput {...props} type={visible ? "text" : "password"} className="pr-11 font-mono text-sm" />
      <button
        type="button"
        aria-label={t(visible ? "common.hide" : "common.show")}
        onClick={() => setVisible((v) => !v)}
        className="absolute inset-y-1 right-1 flex w-8 items-center justify-center rounded-md text-muted hover:text-fg"
      >
        <Icon size={17} aria-hidden />
      </button>
    </div>
  );
}

export function TextArea({ onChange, className, mono, rows = 3, ...rest }) {
  return (
    <textarea
      rows={rows}
      {...useControl()}
      className={cx(CONTROL, "px-3 py-2", mono && "font-mono text-sm", className)}
      onChange={(e) => onChange?.(e.target.value)}
      {...rest}
    />
  );
}

// options: [{ value, label, disabled? }] o [{ group, options: [...] }]
export function Select({ value, onChange, options, className, ...rest }) {
  const item = (o) => (
    <option key={o.value} value={o.value} disabled={o.disabled}>
      {o.label}
    </option>
  );
  return (
    <div className="relative">
      <select
        {...useControl()}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        className={cx(CONTROL, "h-10 appearance-none pl-3 pr-9", className)}
        {...rest}
      >
        {options.map((o) =>
          o.group ? (
            <optgroup key={o.group} label={o.group}>
              {o.options.map(item)}
            </optgroup>
          ) : (
            item(o)
          ),
        )}
      </select>
      <ChevronDown size={17} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden />
    </div>
  );
}

// Buscador suelto en una barra de filtros: la etiqueta existe pero no se ve.
export function SearchInput({ value, onChange, label, placeholder, className, ...rest }) {
  const t = useT();
  return (
    <div className={cx("relative", className)}>
      <Search size={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden />
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder ?? label}
        value={value}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        className={cx(CONTROL, "h-10 pl-10 pr-10 [&::-webkit-search-cancel-button]:hidden")}
        {...rest}
      />
      {value && (
        <button
          type="button"
          aria-label={t("common.clear")}
          onClick={() => onChange("")}
          className="absolute inset-y-1 right-1 flex w-8 items-center justify-center rounded-md text-muted hover:text-fg"
        >
          <X size={16} aria-hidden />
        </button>
      )}
    </div>
  );
}

// Encender o apagar algo que se aplica al momento.
export function Switch({ checked, onChange, label, help, disabled, hideLabel, className }) {
  const id = useId();
  return (
    <div className={cx("flex items-start gap-3", className)}>
      <RxSwitch.Root
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        aria-label={hideLabel ? label : undefined}
        aria-describedby={help ? `${id}-help` : undefined}
        className="relative h-6 w-11 shrink-0 rounded-full border border-control bg-surface-2 transition-colors disabled:cursor-not-allowed disabled:opacity-60 data-[state=checked]:border-accent data-[state=checked]:bg-accent"
      >
        <RxSwitch.Thumb className="block h-4 w-4 translate-x-[3px] rounded-full bg-control transition-transform data-[state=checked]:translate-x-[22px] data-[state=checked]:bg-accent-on" />
      </RxSwitch.Root>
      {!hideLabel && (
        <div className="min-w-0">
          <label htmlFor={id} className="font-semibold">
            {label}
          </label>
          {help && (
            <p id={`${id}-help`} className="text-sm text-muted">
              {help}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// checked: true | false | "indeterminate"
export function Checkbox({ checked, onChange, label, help, disabled, hideLabel, meta, className }) {
  const id = useId();
  return (
    <div className={cx("flex items-start gap-3", className)}>
      {/* Desactivada: se apaga la casilla, no el texto, que es donde se explica por qué. */}
      <RxCheckbox.Root
        id={id}
        checked={checked}
        onCheckedChange={(v) => onChange(v === true)}
        disabled={disabled}
        aria-label={hideLabel ? label : undefined}
        aria-describedby={help ? `${id}-help` : undefined}
        className="relative mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border border-control bg-surface after:absolute after:-inset-1.5 disabled:cursor-not-allowed disabled:opacity-60 data-[state=checked]:border-accent data-[state=indeterminate]:border-accent data-[state=checked]:bg-accent data-[state=indeterminate]:bg-accent"
      >
        <RxCheckbox.Indicator className="text-accent-on">
          {checked === "indeterminate" ? <span className="block h-0.5 w-2.5 bg-current" /> : <Check size={15} strokeWidth={3} aria-hidden />}
        </RxCheckbox.Indicator>
      </RxCheckbox.Root>
      {!hideLabel && (
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <label htmlFor={id} className={cx(disabled && "text-muted")}>
              {label}
            </label>
            {meta}
          </div>
          {help && (
            <p id={`${id}-help`} className="text-sm text-muted">
              {help}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/*
  Elegir UNA opción de entre pocas, viendo todas. Va dentro de un <FieldGroup>.
  options: [{ value, label, help?, meta?, disabled? }]
  columns: clases de rejilla, p. ej. "sm:grid-cols-2".
*/
export function RadioCards({ value, onChange, options, label, columns = "" }) {
  const base = useId();
  return (
    <RadioGroup.Root
      value={value ?? ""}
      onValueChange={onChange}
      aria-label={label}
      className={cx("grid gap-2", columns)}
    >
      {options.map((o) => {
        const id = `${base}-${o.value}`;
        return (
          <div
            key={o.value}
            className={cx(
              "relative flex items-start gap-3 rounded-xl border p-3.5 transition-colors",
              o.value === value ? "border-accent bg-accent-soft" : "border-line bg-surface",
              o.value !== value && !o.disabled && "hover:border-control",
            )}
          >
            <RadioGroup.Item
              id={id}
              value={o.value}
              disabled={o.disabled}
              aria-describedby={o.help ? `${id}-help` : undefined}
              // Toda la tarjeta es zona de pulsación.
              className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-control bg-surface after:absolute after:inset-0 after:rounded-xl disabled:cursor-not-allowed disabled:opacity-60 data-[state=checked]:border-accent"
            >
              <RadioGroup.Indicator className="h-2.5 w-2.5 rounded-full bg-accent" />
            </RadioGroup.Item>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <label htmlFor={id} className={cx("font-semibold", o.disabled && "text-muted")}>
                  {o.label}
                </label>
                {o.meta}
              </div>
              {o.help && (
                <p id={`${id}-help`} className="mt-0.5 text-sm text-muted">
                  {o.help}
                </p>
              )}
            </div>
          </div>
        );
      })}
    </RadioGroup.Root>
  );
}

// Igual que RadioCards, en una línea: para 2-4 opciones de una o dos palabras.
export function Segmented({ value, onChange, options, label, className }) {
  return (
    <RadioGroup.Root
      value={value}
      onValueChange={onChange}
      aria-label={label}
      className={cx("inline-flex w-fit max-w-full flex-wrap rounded-lg border border-control bg-surface p-0.5", className)}
    >
      {options.map((o) => (
        <RadioGroup.Item
          key={o.value}
          value={o.value}
          disabled={o.disabled}
          className="min-h-9 rounded-md px-3.5 text-sm font-semibold text-muted hover:text-fg disabled:opacity-60 data-[state=checked]:bg-accent data-[state=checked]:text-accent-on"
        >
          {o.label}
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}
