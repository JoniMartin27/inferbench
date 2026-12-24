// Con qué modelo arrancar: cada motor lo lee de una forma (lib/engineStart.js).
import { useState } from "react";
import { useI18n } from "../../i18n/index.jsx";
import { isImageModel } from "../../lib/domain.js";
import { startModelKind } from "../../lib/engineStart.js";
import { formatGb } from "../../lib/format.js";
import { localKind } from "../../lib/modelGuide.js";
import { useLocalModels, useModels } from "../../state/queries.js";
import { Field, Loading, Select, TextInput } from "../../ui/index.js";

const OTHER = "__other__";

export function StartModel({ engineId, form, set, error }) {
  const kind = startModelKind(engineId);
  if (kind === "gguf") return <FileChoice form={form} set={set} error={error} />;
  if (kind === "repo") return <RepoChoice form={form} set={set} error={error} />;
  return null;
}

// Desplegable con lo conocido y, debajo, el texto libre si se elige «otro».
function Choice({ options, loading, otherLabel, textLabel, help, model, onPick, error }) {
  const { t } = useI18n();
  const known = options.some((o) => o.value === model);
  const [other, setOther] = useState(false);
  if (loading) return <Loading className="py-2" />;
  const typing = other || (!!model && !known) || !options.length;
  return (
    <>
      {options.length > 0 && (
        <Field label={t("engines.start.model")} error={typing ? null : error}>
          <Select
            value={typing ? OTHER : model}
            onChange={(v) => {
              setOther(v === OTHER);
              onPick(v === OTHER ? "" : v);
            }}
            options={[
              { value: "", label: t("engines.start.chooseModel") },
              ...options,
              { value: OTHER, label: otherLabel },
            ]}
          />
        </Field>
      )}
      {typing && (
        <Field label={textLabel} help={help} error={error}>
          <TextInput mono value={model} onChange={onPick} />
        </Field>
      )}
    </>
  );
}

function FileChoice({ form, set, error }) {
  const { t, lang } = useI18n();
  const local = useLocalModels();
  const files = (local.data ?? []).filter((f) => localKind(f) === "model");
  // Un modelo que entiende imágenes necesita además su fichero de visión.
  const pick = (model) => {
    const file = files.find((f) => f.path === model);
    const options = { ...form.options };
    if (file?.mmproj) options.mmproj = file.mmproj;
    else delete options.mmproj;
    set({ model, options });
  };
  return (
    <Choice
      loading={local.isPending}
      options={files.map((f) => ({ value: f.path, label: `${f.filename} (${formatGb(f.size_gb, lang)})` }))}
      otherLabel={t("engines.start.otherFile")}
      textLabel={t("engines.start.filePath")}
      help={t("engines.start.filePathHelp")}
      model={form.model}
      onPick={pick}
      error={error}
    />
  );
}

function RepoChoice({ form, set, error }) {
  const { t } = useI18n();
  const models = useModels();
  const repos = (models.data ?? []).filter((m) => m.hf_repo && !isImageModel(m));
  return (
    <Choice
      loading={models.isPending}
      options={repos.map((m) => ({ value: m.hf_repo, label: m.name }))}
      otherLabel={t("engines.start.otherRepo")}
      textLabel={t("engines.start.repo")}
      help={t("engines.start.repoHelp")}
      model={form.model}
      onPick={(model) => set({ model })}
      error={error}
    />
  );
}
