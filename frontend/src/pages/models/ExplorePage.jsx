// Encontrar un modelo entre los del catálogo. Los filtros viven en la dirección: volver atrás
// desde una ficha los conserva.
import { useEffect, useMemo, useState } from "react";
import { useNavigationType, useSearchParams } from "react-router";
import { SearchX } from "lucide-react";
import { useI18n } from "../../i18n/index.jsx";
import {
  DEFAULT_FILTERS,
  SORTS,
  familiesOf,
  familyName,
  filterCatalog,
  isDefaultCalc,
  isFiltering,
  readFilters,
  writeFilters,
} from "../../lib/catalog.js";
import { DEFAULT_HUB_FILTERS, writeHubFilters } from "../../lib/hub.js";
import { MODEL_USES } from "../../lib/domain.js";
import { useModels } from "../../state/queries.js";
import { Button, EmptyState, Field, QueryState, SearchInput, Section, Select, Switch } from "../../ui/index.js";
import { CalcOptions } from "./CalcOptions.jsx";
import { ModelList } from "./ModelList.jsx";
import { ModelsFrame } from "./ModelsFrame.jsx";
import { Recommended } from "./Recommended.jsx";
import { useCatalog } from "../../state/catalog.js";

// hidden: cuántos no funcionan aquí; sin definir mientras se calcula.
function Filters({ filters, onChange, families, hidden }) {
  const { t } = useI18n();
  const hiddenText = hidden > 0 ? t(filters.all ? "models.filter.included" : "models.filter.hidden", { n: hidden }) : t("models.filter.noneHidden");
  const any = { value: "", label: t("models.filter.any") };
  return (
    <div className="flex flex-col gap-4">
      <SearchInput
        className="max-w-xl"
        value={filters.query}
        onChange={(query) => onChange({ query })}
        label={t("models.filter.search")}
        placeholder={t("models.filter.placeholder")}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t("models.filter.use")}>
          <Select
            value={filters.use}
            onChange={(use) => onChange({ use })}
            options={[any, ...MODEL_USES.map((u) => ({ value: u, label: t(`domain.use.${u}`) }))]}
          />
        </Field>
        <Field label={t("models.filter.family")}>
          <Select
            value={filters.family}
            onChange={(family) => onChange({ family })}
            options={[any, ...families.map((f) => ({ value: f, label: familyName(f) }))]}
          />
        </Field>
        <Field label={t("models.filter.sort")}>
          <Select
            value={filters.sort}
            onChange={(sort) => onChange({ sort })}
            options={SORTS.map((s) => ({ value: s, label: t(`models.sort.${s}`) }))}
          />
        </Field>
      </div>
      <Switch
        checked={!filters.all}
        onChange={(only) => onChange({ all: !only })}
        label={t("models.filter.onlyMine")}
        help={hidden == null ? undefined : hiddenText}
      />
    </div>
  );
}

// El catálogo es una selección: lo que no esté aquí se busca en todo Hugging Face.
function HubLink({ query, ...rest }) {
  const { t } = useI18n();
  const text = query.trim();
  return (
    <Button {...rest} to={`/models/hub?${writeHubFilters({ ...DEFAULT_HUB_FILTERS, query: text })}`}>
      {text ? t("hub.searchFor", { query: text }) : t("hub.searchAll")}
    </Button>
  );
}

function NothingFound({ filters, hidden, onChange }) {
  const { t } = useI18n();
  const showable = hidden > 0 && !filters.all;
  return (
    <EmptyState
      icon={SearchX}
      title={t("models.list.empty")}
      action={
        <>
          {showable && <Button onClick={() => onChange({ all: true })}>{t("models.list.showHidden", { n: hidden })}</Button>}
          <HubLink query={filters.query} variant="primary" />
          <Button onClick={() => onChange({ query: "", use: "", family: "" })}>{t("models.list.clear")}</Button>
        </>
      }
    >
      {t(showable ? "models.list.emptyHidden" : "models.list.emptyHint", { n: hidden })}
    </EmptyState>
  );
}

/*
  Mandan los filtros en memoria y la dirección los sigue: el router la actualiza con un poco de
  retraso, y un buscador atado a ella perdería letras al escribir deprisa. Solo se relee al
  llegar por un enlace (nuestros cambios son siempre REPLACE).
*/
function useFilters() {
  const [params, setParams] = useSearchParams();
  const navigation = useNavigationType();
  const [filters, setFilters] = useState(() => readFilters(params));
  useEffect(() => {
    if (navigation !== "REPLACE") setFilters(readFilters(params));
  }, [params, navigation]);
  const onChange = (patch) => {
    const next = { ...filters, ...patch };
    setFilters(next);
    setParams(writeFilters(next), { replace: true });
  };
  return [filters, onChange];
}

export default function ExplorePage() {
  const { t } = useI18n();
  const [filters, onChange] = useFilters();
  const catalog = useCatalog(filters);

  const found = useMemo(
    () => (catalog.data ? filterCatalog(catalog.data, filters, (u) => t(`domain.use.${u}`)) : null),
    [catalog.data, filters, t],
  );
  const { data: models } = useModels();
  const families = useMemo(() => familiesOf(models), [models]);
  const browsing = !isFiltering(filters);

  return (
    <ModelsFrame>
      {/* Fuera de la espera: al recalcular no puede desaparecer el control que se está usando. */}
      <div className="flex flex-col gap-5">
        <Filters filters={filters} onChange={onChange} families={families} hidden={found?.hidden} />
        <CalcOptions filters={filters} onChange={onChange} />
      </div>
      <QueryState query={{ ...catalog, data: found ?? undefined }} loadingLabel={t("models.list.loading")}>
        {({ text, image, hidden }) => (
          <>
            {/* Las recomendaciones llevan su propio cálculo: con otros supuestos no cuadrarían. */}
            {browsing && isDefaultCalc(filters) && <Recommended rows={catalog.data} low={filters.low} onLow={(low) => onChange({ low })} />}
            <p role="status" className="sr-only">
              {t("models.list.count", { n: text.length + image.length })}
            </p>
            {text.length > 0 && (
              <Section
                title={t(browsing ? "models.list.all" : "models.list.matches")}
                description={t("models.list.count", { n: text.length })}
              >
                <ModelList
                  // Al cambiar de filtro, cada lista vuelve a empezar recogida.
                  key={JSON.stringify(filters)}
                  rows={text}
                  grouped={filters.sort === DEFAULT_FILTERS.sort}
                  label={t("models.list.all")}
                />
              </Section>
            )}
            {image.length > 0 && (
              <Section title={t("models.list.image")} description={t("models.list.imageLead")}>
                <ModelList rows={image} label={t("models.list.image")} />
              </Section>
            )}
            {!text.length && !image.length ? (
              <NothingFound filters={filters} hidden={hidden} onChange={onChange} />
            ) : (
              <HubLink query={filters.query} className="self-start" />
            )}
          </>
        )}
      </QueryState>
    </ModelsFrame>
  );
}
