// Arranque a mano. Es la excepción: al medir o usar, el motor se arranca solo.
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client.js";
import { EngineOptions } from "../../components/EngineOptions.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { isCloud } from "../../lib/domain.js";
import { engineOptions, toEngineOpts } from "../../lib/engineOptions.js";
import { buildStartBody, explainError, startErrors } from "../../lib/engineStart.js";
import { useBenchmark } from "../../state/benchmark.jsx";
import { useDraft } from "../../state/prefs.jsx";
import { keys } from "../../state/queries.js";
import { useQuality } from "../../state/quality.jsx";
import { useServe } from "../../state/serve.js";
import {
  Button,
  Callout,
  Checkbox,
  Dialog,
  Disclosure,
  Field,
  FieldGroup,
  NumberInput,
  Segmented,
  TextArea,
  useConfirm,
  useToast,
} from "../../ui/index.js";
import { StartModel } from "./StartModel.jsx";

export function StartDialog({ engine, runtime: wanted, onClose }) {
  const { t } = useI18n();
  const toast = useToast();
  const confirm = useConfirm();
  const client = useQueryClient();
  const benchmark = useBenchmark();
  const quality = useQuality();
  const serve = useServe();
  const { id, name, default_port: defaultPort, runtimes, default_runtime: fallback } = engine.meta;

  const isReady = (r) => engine.runtimes.some((x) => x.runtime === r && x.ready);
  const [form, setForm] = useDraft(`engine-start:${id}`, {
    runtime: fallback,
    model: "",
    port: "",
    gpu: true,
    options: {},
  });
  // Las variables de entorno pueden llevar claves: no se guardan en el borrador.
  const [env, setEnv] = useState("");
  const runtime = [wanted, form.runtime, fallback, ...runtimes].find((r) => r && isReady(r));
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  const [tried, setTried] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const values = { ...form, env };
  const errors = startErrors(id, values);
  const shown = (key) => (tried && errors[key] ? t(`engines.start.error.${errors[key]}`) : null);
  const changed =
    Object.keys(toEngineOpts(id, "start", form.options)).length + (env.trim() ? 1 : 0);
  // Los motores locales comparten la gráfica: con algo midiéndose el backend contesta 409.
  const blocked = quality.job
    ? t("errors.measurementRunning")
    : benchmark.busy && !isCloud(benchmark.config?.engine)
      ? t("errors.benchmarkRunning")
      : null;

  const submit = async (event) => {
    event?.preventDefault();
    if (pending || blocked) return;
    setTried(true);
    setError(null);
    if (Object.keys(errors).length) return;
    const serving = serve.status?.served || serve.loading;
    if (id === "llamacpp" && serving && !(await confirm({
      title: t("engines.start.replaceServed.title"),
      body: t("engines.start.replaceServed.body"),
      action: t("engines.start.replaceServed.action"),
      danger: true,
    }))) {
      return;
    }
    setPending(true);
    try {
      await api.startEngine(id, buildStartBody(id, { ...values, runtime }));
      toast.ok(t("engines.start.started", { engine: name }));
      client.invalidateQueries({ queryKey: keys.engines });
      if (open.current) onClose();
    } catch (e) {
      // Si el diálogo ya se cerró, el fallo no puede quedarse sin decir.
      if (open.current) setError(explainError(e, t, t("engines.start.failed")));
      else toast.error(e);
    } finally {
      if (open.current) setPending(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t("engines.start.title", { engine: name })}
      description={t("engines.start.description")}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="primary" loading={pending} blocked={blocked} onClick={submit}>
            {t("engines.start.submit")}
          </Button>
        </>
      }
    >
      <form onSubmit={submit} noValidate className="flex flex-col gap-5">
        {runtimes.length > 1 && (
          <FieldGroup
            label={t("engines.start.runtime")}
            help={runtimes.every(isReady) ? undefined : t("engines.start.runtimeUnavailable")}
          >
            <Segmented
              label={t("engines.start.runtime")}
              value={runtime}
              onChange={(r) => set({ runtime: r })}
              options={runtimes.map((r) => ({
                value: r,
                label: t(r === "docker" ? "engines.start.withDocker" : "engines.start.native"),
                disabled: !isReady(r),
              }))}
            />
          </FieldGroup>
        )}
        <StartModel engineId={id} form={form} set={set} error={shown("model")} />
        <Field
          label={t("engines.start.port")}
          help={t("engines.start.portHelp", { port: defaultPort })}
          error={shown("port")}
        >
          <NumberInput
            value={form.port}
            onChange={(port) => set({ port })}
            placeholder={String(defaultPort)}
            min={1}
            max={65535}
          />
        </Field>
        <Checkbox label={t("engines.start.gpu")} checked={form.gpu} onChange={(gpu) => set({ gpu })} />
        <Disclosure
          title={t("common.advanced")}
          summary={
            changed
              ? t("engines.start.advancedSet", { count: changed })
              : t("engines.start.advancedSummary")
          }
        >
          <div className="flex flex-col gap-5">
            {engineOptions(id, "start").length > 0 && (
              <EngineOptions
                engineId={id}
                where="start"
                values={form.options}
                onChange={(options) => set({ options })}
              />
            )}
            <Field label={t("engines.start.env")} help={t("engines.start.envHelp")} error={shown("env")}>
              <TextArea mono value={env} onChange={setEnv} />
            </Field>
          </div>
        </Disclosure>
        {tried && errors.options && (
          <Callout tone="bad" live>
            {t("engines.start.error.options")}
          </Callout>
        )}
        {runtime === "docker" && <Callout>{t("engines.start.dockerWait")}</Callout>}
        {error && (
          <Callout tone="bad" live>
            <p>{error.text}</p>
            {error.detail && (
              <p className="mt-1 break-words text-sm">
                {t("common.technicalDetail")}: {error.detail}
              </p>
            )}
          </Callout>
        )}
        {/* Intro en un campo de texto envía el formulario. */}
        <button type="submit" className="sr-only" tabIndex={-1} aria-hidden>
          {t("engines.start.submit")}
        </button>
      </form>
    </Dialog>
  );
}
