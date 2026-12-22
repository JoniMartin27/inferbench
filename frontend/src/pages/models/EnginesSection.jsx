// Con qué motores se puede usar este modelo aquí y, si no se puede, por qué.
import { QuantName, Verdict } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { canRunStatus } from "../../lib/domain.js";
import { measureLink } from "../../lib/modelGuide.js";
import { Button, Card, Meta, Mono, QueryState, Section } from "../../ui/index.js";

function EngineRow({ row, model }) {
  const { t } = useI18n();
  const { id, name, status, quant, problem, canMeasure, docker } = row;
  const link = measureLink({ model: model.id, engine: id, quant: id === "ollama" ? null : quant });
  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-line px-5 py-4 last:border-0">
      <div className="min-w-0 flex-1 basis-72">
        <h3 className="font-semibold">{name}</h3>
        {(quant || (id === "ollama" && canRunStatus(status))) && (
          <Meta className="text-sm">
            {/* Ollama trae el modelo en la versión de su etiqueta: la que se calcule da igual. */}
            {id === "ollama" ? <Mono>{model.ollama_tag}</Mono> : <QuantName quant={quant} />}
          </Meta>
        )}
        {problem && <p className="mt-1 max-w-prose text-sm text-muted">{t(`models.engines.problem.${problem}${problem === "tooBig" && docker ? "Docker" : ""}`)}</p>}
        {!problem && docker && <p className="mt-1 max-w-prose text-sm text-muted">{t("models.engines.dockerNote")}</p>}
      </div>
      <div className="flex w-full items-center justify-between gap-4 sm:w-auto">
        <span className="w-36">
          <Verdict status={status} />
        </span>
        <span className="flex w-44 justify-end">
          {canMeasure && (
            <Button size="sm" to={link}>
              {t("models.engines.measure", { engine: name })}
            </Button>
          )}
          {problem === "notInstalled" && (
            <Button size="sm" to="/engines">
              {t("models.engines.install")}
              <span className="sr-only"> {name}</span>
            </Button>
          )}
        </span>
      </div>
    </li>
  );
}

export function EnginesSection({ model, query, rows }) {
  const { t } = useI18n();
  return (
    <Section title={t("models.engines.title")} description={t("models.engines.lead")}>
      <QueryState query={query} loadingLabel={t("models.engines.loading")}>
        {() => (
          <Card as="ul" padded={false} className="overflow-hidden">
            {rows.map((row) => (
              <EngineRow key={row.id} row={row} model={model} />
            ))}
          </Card>
        )}
      </QueryState>
      <p className="max-w-prose text-sm text-muted">{t("models.engines.cloud")}</p>
    </Section>
  );
}
