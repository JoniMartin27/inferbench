// Con qué motor se mide: agrupados, con lo que le falta a cada uno y cómo le iría al modelo.
import { useT } from "../../i18n/index.jsx";
import { Verdict } from "../../components/domain.jsx";
import { ENGINES, ENGINE_GROUPS, isCloud, isImageModel } from "../../lib/domain.js";
import { changeEngine, engineState, engineUsable, lacksSource } from "../../lib/measureForm.js";
import { useModelEngines } from "../../state/queries.js";
import { FieldGroup, RadioCards, TextLink } from "../../ui/index.js";

export function EngineChoice({ measure }) {
  const t = useT();
  const { form, setForm, engines, keys, model, usesFile } = measure;
  const { data: fits } = useModelEngines(!usesFile && model && !isImageModel(model) ? model.id : null);

  const option = (id) => {
    const engine = engines?.find((e) => e.meta.id === id);
    const { state } = engineState(engine);
    const missing = !usesFile && lacksSource(form, model, id);
    let status = state === "unknown" ? null : t(`measure.engine.state.${state}`);
    if (state === "cloud") status = keys ? t(`measure.engine.key.${keys[id] ? "saved" : "none"}`) : null;
    if (state === "ready" && ENGINES[id].group === "docker") status = t("measure.engine.state.dockerReady");
    if (missing) status = t("measure.engine.noModel", { model: model.name });
    const fit = !missing && !isCloud(id) && fits?.find((f) => f.engine_id === id);
    return {
      value: id,
      label: engine?.meta.name ?? id,
      help: [t(`domain.engine.desc.${id}`), status].filter(Boolean).join(" "),
      meta: fit && <Verdict status={fit.status} />,
      disabled: !!engine && !engineUsable(engine),
    };
  };

  return (
    <div className="flex flex-col gap-6">
      {ENGINE_GROUPS.map((group) => (
        <FieldGroup key={group} label={t(`domain.engine.group.${group}`)} help={t(`domain.engine.groupDesc.${group}`)}>
          <RadioCards
            label={t(`domain.engine.group.${group}`)}
            columns="sm:grid-cols-2"
            value={form.engine}
            onChange={(id) => setForm((f) => changeEngine(f, id))}
            options={Object.keys(ENGINES)
              .filter((id) => ENGINES[id].group === group && ENGINES[id].benchmark !== false)
              .map(option)}
          />
        </FieldGroup>
      ))}
      <p className="flex flex-wrap gap-x-6 gap-y-2">
        <TextLink to="/engines">{t("measure.engine.manage")}</TextLink>
        <TextLink to="/settings/keys">{t("measure.engine.manageKeys")}</TextLink>
      </p>
    </div>
  );
}
