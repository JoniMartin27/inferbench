// Opciones avanzadas de un motor, pintadas desde lib/engineOptions.js. Las usan Medir
// (where="benchmark") y Motores (where="start"). Vacío = automático.
import { useI18n } from "../i18n/index.jsx";
import { engineOptions, optionError } from "../lib/engineOptions.js";
import { formatNumber } from "../lib/format.js";
import { Field, NumberInput, Select, TextInput } from "../ui/index.js";

function OptionField({ option, value, onChange }) {
  const { t, lang } = useI18n();
  const limits =
    option.type === "number"
      ? { min: formatNumber(option.min, lang, 2), max: formatNumber(option.max, lang, 2) }
      : null;
  const error = optionError(option, value);
  return (
    <Field
      label={t(`options.${option.key}.label`)}
      help={t(`options.${option.key}.help`)}
      error={error && t(`options.error.${error}`, limits)}
    >
      {option.type === "toggle" && (
        <Select
          value={value == null ? "" : String(value)}
          onChange={(v) => onChange(v === "" ? null : v === "true")}
          options={[
            { value: "", label: t("options.auto") },
            { value: "true", label: t("options.on") },
            { value: "false", label: t("options.off") },
          ]}
        />
      )}
      {option.type === "choice" && (
        <Select
          value={value ?? ""}
          onChange={(v) => onChange(v || null)}
          options={[
            { value: "", label: t("options.auto") },
            ...option.options.map((o) => ({ value: o, label: o })),
          ]}
        />
      )}
      {option.type === "number" && (
        <NumberInput
          value={value ?? ""}
          onChange={onChange}
          min={option.min}
          max={option.max}
          step={option.step ?? 1}
          placeholder={t("options.auto")}
        />
      )}
      {option.type === "text" && <TextInput mono value={value ?? ""} onChange={onChange} />}
    </Field>
  );
}

// values: { clave: valor }. onChange recibe el objeto entero. exclude: claves que la página
// ya enseña en otro sitio.
export function EngineOptions({ engineId, where, values, onChange, exclude = [] }) {
  const { t } = useI18n();
  const visible = engineOptions(engineId, where).filter(
    (o) => !exclude.includes(o.key) && (!o.needs || values[o.needs]),
  );
  const field = (option) => (
    <OptionField
      key={option.key}
      option={option}
      value={values[option.key]}
      onChange={(v) => onChange({ ...values, [option.key]: v })}
    />
  );
  const basic = visible.filter((o) => !o.group);
  const speculative = visible.filter((o) => o.group === "speculative");
  return (
    <div className="flex flex-col gap-8">
      {basic.length > 0 && <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">{basic.map(field)}</div>}
      {speculative.length > 0 && (
        <div role="group" aria-label={t("glossary.speculative.name")}>
          <p className="font-semibold">{t("glossary.speculative.name")}</p>
          <p className="mb-4 mt-1 max-w-prose text-sm text-muted">
            {t("glossary.speculative.short")} {t("options.speculativeNote")}
          </p>
          <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">{speculative.map(field)}</div>
        </div>
      )}
    </div>
  );
}
