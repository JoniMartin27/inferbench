// Cómo se hace la medida. Vacío = lo que recomienda InferBench.
import { useT } from "../../i18n/index.jsx";
import { LOSS_OPTIONS, lossOptionInvalid } from "../../lib/compressionLoss.js";
import { Disclosure, Field, NumberInput } from "../../ui/index.js";

export function LossOptions({ values, onChange }) {
  const t = useT();
  const touched = LOSS_OPTIONS.filter((o) => values[o.key] !== "").length;
  return (
    <Disclosure
      title={t("common.advanced")}
      summary={touched ? t("measure.advanced.touched", { n: touched }) : t("compression.options.default")}
    >
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-3">
        {LOSS_OPTIONS.map((option) => (
          <Field
            key={option.key}
            label={t(`compression.options.${option.key}.label`)}
            help={t(`compression.options.${option.key}.help`)}
            error={
              lossOptionInvalid(option, values[option.key]) &&
              t("compression.options.error", { min: option.min, max: option.max })
            }
          >
            <NumberInput
              min={option.min}
              max={option.max}
              step={1}
              placeholder={t(`compression.options.${option.key}.placeholder`)}
              value={values[option.key]}
              onChange={(value) => onChange({ ...values, [option.key]: value })}
            />
          </Field>
        ))}
      </div>
    </Disclosure>
  );
}
