// Decisión 1: qué modelo. Del catálogo, un fichero del equipo, o un nombre escrito a mano en los
// motores que no tienen lista (la nube, y las etiquetas de Ollama).
import { useState } from "react";
import { useI18n, useT } from "../../i18n/index.jsx";
import { ModelPicker } from "../../components/ModelPicker.jsx";
import { ModelUses, Verdict } from "../../components/domain.jsx";
import { ENGINES } from "../../lib/domain.js";
import { formatGb, formatParams } from "../../lib/format.js";
import { pickModel } from "../../lib/measureForm.js";
import { gpuMemory } from "../../lib/modelGuide.js";
import { useHardware } from "../../state/queries.js";
import { Button, Callout, Card, Field, Loading, Meta, PasswordInput, Section, TextInput } from "../../ui/index.js";

function LocalFile({ measure }) {
  const { t, lang } = useI18n();
  const { data: hardware } = useHardware();
  const { resolved, files, localFile } = measure;
  const file = resolved.local;
  return (
    <>
      <p className="break-words text-lg font-semibold">{file.filename}</p>
      <Meta className="mt-1">
        {t("measure.model.fromDisk")}
        {file.params_b != null && formatParams(file.params_b, lang)}
        {file.mmproj && t("domain.use.vision")}
      </Meta>
      {file.size_gb != null && (
        <p className="mt-3 text-muted">
          {hardware?.primary_vram_gb
            ? t("measure.model.sizeVsGpu", { size: formatGb(file.size_gb, lang), vram: formatGb(gpuMemory(hardware), lang) })
            : t("measure.model.size", { size: formatGb(file.size_gb, lang) })}
        </p>
      )}
      {files && !localFile && (
        <Callout tone="warn" className="mt-4">
          {t("measure.model.fileNotFound", { path: file.path })}
        </Callout>
      )}
    </>
  );
}

function CatalogModel({ measure }) {
  const { t, lang } = useI18n();
  const { form, model, models, quants, resolved, versioned, checking } = measure;
  if (!model) {
    return models ? (
      <>
        <p className="text-lg font-semibold">{form.model}</p>
        <p className="mt-1 text-muted">{t("measure.model.notInCatalog")}</p>
      </>
    ) : (
      <Loading className="py-0" />
    );
  }
  const status = quants?.find((q) => q.quant === resolved.quant)?.status;
  return (
    <>
      <p className="text-lg font-semibold">{model.name}</p>
      <Meta className="mt-1">
        {formatParams(model.params_b, lang)}
        <ModelUses model={model} />
      </Meta>
      {versioned && (
        <div className="mt-3">
          {checking ? <Loading label={t("measure.model.checking")} className="py-1" /> : <Verdict status={status ?? (quants ? "fail" : null)} explain />}
        </div>
      )}
    </>
  );
}

function CloudModel({ measure }) {
  const t = useT();
  const { form, patch, engine, keys, typedKey, setTypedKey } = measure;
  const name = engine?.meta.name ?? form.engine;
  const saved = !!keys?.[form.engine];
  return (
    <>
      <Field
        label={t("measure.model.cloudLabel", { engine: name })}
        help={t("measure.model.cloudHelp", { example: ENGINES[form.engine].modelExample })}
      >
        <TextInput mono value={form.customModel} onChange={(customModel) => patch({ customModel })} />
      </Field>
      <Field
        optional={saved}
        label={t("measure.model.keyLabel", { engine: name })}
        help={t(saved ? "measure.model.keySaved" : "measure.model.keyHelp")}
      >
        <PasswordInput value={typedKey} onChange={setTypedKey} autoComplete="off" spellCheck={false} />
      </Field>
    </>
  );
}

export function ModelStep({ measure }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { form, patch, setForm, cloud, usesFile } = measure;
  const ollama = form.engine === "ollama";
  const tag = ollama && form.customModel.trim();
  const chosen = usesFile || !!form.model;
  return (
    <Section title={t("measure.model.title")} description={t(cloud ? "measure.model.leadCloud" : "measure.model.lead")}>
      {cloud ? (
        <CloudModel measure={measure} />
      ) : (
        <>
          {!tag && (
            <Card className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 max-w-prose flex-1">
                {usesFile && <LocalFile measure={measure} />}
                {!usesFile && form.model && <CatalogModel measure={measure} />}
                {!chosen && <p className="text-muted">{t("measure.model.none")}</p>}
              </div>
              {/* Sin modelo, elegirlo es lo primero que hay que hacer. */}
              <Button variant={chosen ? "secondary" : "primary"} onClick={() => setOpen(true)}>
                {t(chosen ? "measure.model.change" : "measure.model.choose")}
              </Button>
            </Card>
          )}
          {ollama && (
            <Field optional label={t("measure.model.tagLabel")} help={t("measure.model.tagHelp")}>
              <TextInput mono value={form.customModel} onChange={(customModel) => patch({ customModel })} />
            </Field>
          )}
          <ModelPicker
            open={open}
            onOpenChange={setOpen}
            engine={form.engine}
            allowLocal={!!ENGINES[form.engine].localFiles}
            allowHub={!!ENGINES[form.engine].localFiles}
            onPick={(choice) => setForm((f) => pickModel(f, choice))}
          />
        </>
      )}
    </Section>
  );
}
