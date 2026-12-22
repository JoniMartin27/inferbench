// Qué imagen se pide. Vacío siempre significa «lo que recomienda el modelo», y se enseña cuánto es.
import { useEffect, useRef } from "react";
import { Sparkles, Square } from "lucide-react";
import { useI18n } from "../../i18n/index.jsx";
import { NO_DATA, formatNumber } from "../../lib/format.js";
import { IMAGE_LIMITS, SAMPLERS, SIZES, imageErrors, shapeOf } from "../../lib/serveForm.js";
import { Button, Disclosure, Field, FieldGroup, NumberInput, Segmented, Select, TextArea } from "../../ui/index.js";
import { stopImage } from "./imageStore.js";

const pretty = (size) => size.replace("x", " × ");

export function ImageForm({ form, onChange, defaults, pending, onSubmit }) {
  const { t, lang } = useI18n();
  const set = (key) => (value) => onChange({ ...form, [key]: value });
  const errors = imageErrors(form);
  const invalid = Object.keys(errors).length > 0;
  const message = (field) => {
    const { min, max, step } = IMAGE_LIMITS[field];
    if (errors[field] === "step") return t("use.image.step", { step });
    return errors[field] && t("use.image.range", { min, max: formatNumber(max, lang) });
  };
  const usual = (key) => (defaults?.[key] == null ? NO_DATA : formatNumber(defaults[key], lang, 1));
  const number = (field, props) => (
    <NumberInput
      min={IMAGE_LIMITS[field].min}
      max={IMAGE_LIMITS[field].max}
      value={form[field]}
      onChange={set(field)}
      {...props}
    />
  );
  // «Crear» y «Detener» se turnan: quien va a teclado se quedaría sin foco al desaparecer el suyo.
  const action = useRef(null);
  const wasPending = useRef(pending);
  useEffect(() => {
    if (wasPending.current !== pending && document.activeElement === document.body) {
      action.current.querySelector("button")?.focus({ preventScroll: true });
    }
    wasPending.current = pending;
  }, [pending]);
  const submit = () => !pending && !invalid && form.prompt.trim() && onSubmit();

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && submit()}
      className="flex flex-col gap-5"
    >
      <Field label={t("use.image.prompt")} help={t("use.image.promptHelp")}>
        <TextArea rows={4} value={form.prompt} onChange={set("prompt")} placeholder={t("use.image.promptPlaceholder")} />
      </Field>
      <Field label={t("use.image.negative")} optional>
        <TextArea rows={2} value={form.negative} onChange={set("negative")} placeholder={t("use.image.negativePlaceholder")} />
      </Field>
      <Disclosure title={t("common.advanced")} defaultOpen={invalid}>
        <div className="flex flex-col gap-5 pt-2">
          <Field label={t("use.image.size")}>
            <Select
              value={form.size}
              onChange={set("size")}
              options={[
                {
                  value: "model",
                  label: t("use.image.sizeModel", { size: defaults ? `${defaults.width} × ${defaults.height}` : NO_DATA }),
                },
                ...SIZES.map((size) => ({
                  value: size,
                  label: t(`use.image.sizeOption.${shapeOf(...size.split("x").map(Number))}`, { size: pretty(size) }),
                })),
                { value: "custom", label: t("use.image.sizeCustom") },
              ]}
            />
          </Field>
          {form.size === "custom" && (
            <div className="grid grid-cols-2 gap-4">
              <Field label={t("use.image.width")} error={message("width")}>
                {number("width", { step: 64, placeholder: defaults?.width })}
              </Field>
              <Field label={t("use.image.height")} error={message("height")}>
                {number("height", { step: 64, placeholder: defaults?.height })}
              </Field>
            </div>
          )}
          <Field label={t("use.image.steps")} term="steps" help={t("use.image.stepsHelp", { n: usual("steps") })} error={message("steps")}>
            {number("steps", { step: 1, placeholder: defaults?.steps })}
          </Field>
          <Field label={t("use.image.cfg")} term="cfg" help={t("use.image.cfgHelp", { n: usual("cfg_scale") })} error={message("cfg")}>
            {number("cfg", { step: 0.5, placeholder: defaults?.cfg_scale })}
          </Field>
          <FieldGroup label={t("use.image.seed")} term="seed" help={t("use.image.seedHelp")}>
            <Segmented
              label={t("use.image.seed")}
              value={form.seedMode}
              onChange={set("seedMode")}
              options={[
                { value: "random", label: t("use.image.seedRandom") },
                { value: "fixed", label: t("use.image.seedFixed") },
              ]}
            />
            {form.seedMode === "fixed" && (
              <Field label={t("use.image.seedValue")} error={message("seed")}>
                {number("seed", { step: 1 })}
              </Field>
            )}
          </FieldGroup>
          <Field label={t("use.image.sampler")} help={t("use.image.samplerHelp")}>
            <Select
              value={form.sampler}
              onChange={set("sampler")}
              options={[{ value: "", label: t("common.auto") }, ...SAMPLERS.map((s) => ({ value: s, label: s }))]}
            />
          </Field>
        </div>
      </Disclosure>
      <div ref={action}>
        {pending ? (
          <>
            <Button icon={Square} onClick={stopImage}>
              {t("use.image.stop")}
            </Button>
            <p className="mt-2 text-sm text-muted">{t("use.image.stopNote")}</p>
          </>
        ) : (
          <Button
            type="submit"
            variant="primary"
            icon={Sparkles}
            blocked={(!form.prompt.trim() && t("use.image.needPrompt")) || (invalid && t("use.image.fixErrors"))}
          >
            {t("use.image.create")}
          </Button>
        )}
      </div>
    </form>
  );
}
