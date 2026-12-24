// Elegir qué modelo se carga. Sirve para empezar y para cambiar el que hay.
import { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";
import { api } from "../../api/client.js";
import { ModelPicker } from "../../components/ModelPicker.jsx";
import { ModelUses, useModelName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { isImageModel, quantLevel } from "../../lib/domain.js";
import { httpStatus, humanizeError } from "../../lib/errors.js";
import { formatGb, formatNumber, formatParams } from "../../lib/format.js";
import { updatesEngine } from "../../lib/measureForm.js";
import { EMPTY_LOAD, buildLoadBody, contextError, usableQuants } from "../../lib/serveForm.js";
import { useBestConfigs } from "../../state/catalog.js";
import { useBenchmark } from "../../state/benchmark.jsx";
import { useDraft } from "../../state/prefs.jsx";
import { useQuality } from "../../state/quality.jsx";
import { useEngines, useLocalModels, useModel, useQuants, useRecommendations } from "../../state/queries.js";
import { useServe } from "../../state/serve.js";
import {
  Button,
  Callout,
  Card,
  Disclosure,
  Field,
  Loading,
  Meta,
  NumberInput,
  Section,
  Select,
} from "../../ui/index.js";

// Qué ocupa la gráfica, con enlace. `other`: lo que dijo el backend al rechazar la carga.
function useBusy(other) {
  const { t } = useI18n();
  const modelName = useModelName();
  const benchmark = useBenchmark();
  const { job } = useQuality();
  if (job) return { text: t("use.busy.quality", { model: modelName(job.model) }), to: "/measure/compression" };
  if (benchmark.busy || other) {
    const model = other?.model ?? benchmark.config?.model;
    return {
      text: model ? t("use.busy.test", { model: modelName(model) }) : t("use.busy.someTest"),
      to: "/measure/live",
    };
  }
  return null;
}

// Lo que hay que descargar, si se sabe.
function useDownloadNote(model, quant, quants) {
  const { t, lang } = useI18n();
  const { data: files } = useLocalModels();
  if (!model) return null;
  const folder = model.hf_gguf?.repo?.replace("/", "__");
  const has = folder && quant && files?.some((f) => f.path.includes(folder) && f.quant?.toUpperCase() === quant.toUpperCase());
  if (has) return t("use.load.ready");
  const size = quants?.find((q) => q.quant === quant)?.size_gb;
  if (!files || !size) return t("use.load.downloadUnknown");
  return t("use.load.download", { size: formatGb(size, lang) });
}

/*
  preset: { model, quant } con lo que se abre (de la dirección, o el que ha fallado).
  replacing: hay otro modelo cargado. onDone: se ha empezado a cargar.
*/
export function LoadPanel({ title, note, preset, replacing, onCancel, onDone }) {
  const { t, lang } = useI18n();
  const { load } = useServe();
  const [form, setForm] = useDraft("use.load", { ...EMPTY_LOAD, ...preset });
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rejected, setRejected] = useState(null); // { model? } si el backend dijo que la gráfica está ocupada
  const [error, setError] = useState(null);
  const context = useRef(null);
  const occupied = useBusy(rejected);

  // Lo que llega de fuera manda sobre lo que se dejó a medias.
  const presetKey = preset ? `${preset.model}|${preset.quant}` : null;
  useEffect(() => {
    if (preset) setForm({ ...EMPTY_LOAD, ...preset });
  }, [presetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const recommended = useRecommendations();
  const suggestion = recommended.data?.[0]?.model;
  const chosen = useModel(form.model);
  const model = chosen.data ?? (form.model ? null : suggestion);
  const image = isImageModel(model);
  const textId = image ? null : model?.id;
  // La misma recomendación que la ficha, y la que elige el servidor si no se le dice versión.
  const best = useBestConfigs().data?.find((r) => r.model.id === textId && r.config.engine === "llamacpp")?.config;
  const quants = useQuants({ engine: "llamacpp", modelId: textId });
  const usable = usableQuants(quants.data);
  const auto = best?.feasible ? best.quant : null;
  const quant = usable.some((q) => q.quant === form.quant) ? form.quant : "";
  const none = !!textId && quants.data && usable.length === 0;
  const wrong = contextError(form.context, model);
  const download = useDownloadNote(model, quant || auto, quants.data);
  const updates = updatesEngine(useEngines().data?.find((e) => e.meta.id === "llamacpp"), model);

  const set = (key) => (value) => setForm({ ...form, model: model?.id ?? null, [key]: value });
  const submit = async () => {
    if (wrong) {
      context.current?.querySelector("input")?.focus();
      return;
    }
    setBusy(true);
    setRejected(null);
    setError(null);
    try {
      await load(buildLoadBody({ ...form, quant }, model));
      onDone?.();
    } catch (e) {
      // Otra app, o una prueba que esta ventana no conocía, tiene la gráfica.
      if (httpStatus(e) === 409) {
        const active = await api.activeBenchmarks().catch(() => null);
        if (active?.runs.length || active?.sweep) setRejected({ model: active.runs[0]?.model });
        else setError(e);
      } else setError(e);
    } finally {
      setBusy(false);
    }
  };

  if (!model && (recommended.isPending || chosen.isPending)) return <Loading />;
  return (
    <Section title={title} description={note}>
      {occupied && (
        <Callout
          tone="warn"
          live
          title={occupied.text}
          actions={
            <Button size="sm" to={occupied.to}>
              {t("use.busy.see")}
            </Button>
          }
        >
          {t("use.busy.body")}
        </Callout>
      )}
      <Card className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            {!form.model && model && <p className="text-sm font-semibold text-accent-text">{t("use.load.suggested")}</p>}
            <p className="break-words text-lg font-semibold">{model?.name ?? t("use.load.needModel")}</p>
            {model && (
              <Meta className="text-sm">
                {!image && formatParams(model.params_b, lang)}
                <ModelUses model={model} />
              </Meta>
            )}
          </div>
          <Button onClick={() => setPicking(true)}>{t(model ? "use.load.pick" : "use.load.pickFirst")}</Button>
        </div>
        {none && <Callout tone="bad">{t("use.load.noVersion")}</Callout>}
        {textId && !none && (
          <>
            <Field label={t("use.load.version")} term="quant" help={t("use.load.versionHelp")} className="max-w-md">
              <Select
                value={quant}
                onChange={set("quant")}
                options={[
                  { value: "", label: auto ? t("use.load.versionAutoIs", { quant: auto }) : t("use.load.versionAuto") },
                  ...usable.map((q) => ({
                    value: q.quant,
                    label: [q.quant, t(`domain.quant.${quantLevel(q.quant)}`), formatGb(q.size_gb, lang)].join(" · "),
                  })),
                ]}
              />
            </Field>
            <Disclosure
              title={t("common.advanced")}
              summary={form.context ? t("use.loaded.context", { n: formatNumber(Number(form.context), lang) }) : t("common.auto")}
              defaultOpen={!!wrong}
            >
              <div ref={context} className="max-w-md">
                <Field
                  label={t("use.load.context")}
                  term="context"
                  help={t("use.load.contextHelp")}
                  error={wrong && t("use.load.contextError", { min: formatNumber(wrong.min, lang), max: formatNumber(wrong.max, lang) })}
                >
                  <NumberInput value={form.context} onChange={set("context")} step={1024} placeholder={t("common.auto")} />
                </Field>
              </div>
            </Disclosure>
          </>
        )}
        <div className="flex flex-col gap-3 border-t border-line pt-5">
          {error && (
            <Callout tone="bad" live title={t("use.load.failed")}>
              {humanizeError(error, t)}
            </Callout>
          )}
          {download && !none && <p className="text-muted">{download}</p>}
          {updates && !none && <p className="text-muted">{t("measure.plan.updateEngine")}</p>}
          <div className="flex flex-wrap items-start gap-3">
            <Button
              variant="primary"
              icon={Play}
              loading={busy}
              onClick={submit}
              blocked={(!model && t("use.load.needModel")) || (none && t("use.load.noVersion")) || (occupied && !rejected && t("use.busy.blocked"))}
            >
              {t(replacing ? "use.load.replace" : "use.load.start")}
            </Button>
            {onCancel && <Button onClick={onCancel}>{t("common.cancel")}</Button>}
          </div>
        </div>
      </Card>
      <ModelPicker
        open={picking}
        onOpenChange={setPicking}
        kind="all"
        allowHub
        onPick={({ model: id }) => {
          setForm({ ...EMPTY_LOAD, model: id });
          setRejected(null);
        }}
      />
    </Section>
  );
}
