// Cualquier modelo de Hugging Face. Abrir uno lleva a la misma ficha que los del catálogo.
import { useState } from "react";
import { useSearchParams } from "react-router";
import { HubResults, useHubMeta } from "../../components/HubResults.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { HUB_SIZES, HUB_SORTS, hubIdOf, readHubFilters, repoInQuery, writeHubFilters } from "../../lib/hub.js";
import { useHubSearch } from "../../state/hub.js";
import { Button, Card, Field, SearchInput, Section, Select } from "../../ui/index.js";
import { ModelRow } from "./ModelList.jsx";
import { ModelsFrame } from "./ModelsFrame.jsx";

export default function HubPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  // Mandan los filtros en memoria: un buscador atado a la dirección perdería letras.
  const [filters, setFilters] = useState(() => readHubFilters(params));
  const search = useHubSearch(filters);
  const meta = useHubMeta();
  const pasted = repoInQuery(filters.query);

  const change = (patch) => {
    const next = { ...filters, ...patch };
    setFilters(next);
    setParams(writeHubFilters(next), { replace: true });
  };

  return (
    <ModelsFrame>
      <div className="flex max-w-prose flex-col gap-1">
        <p>{t("hub.lead")}</p>
        <p className="text-sm text-muted">{t("hub.privacy")}</p>
      </div>
      <div className="flex flex-col gap-4">
        <SearchInput
          className="max-w-xl"
          value={filters.query}
          onChange={(query) => change({ query })}
          label={t("hub.search")}
          placeholder={t("hub.placeholder")}
        />
        {pasted && (
          <Button className="self-start" variant="primary" to={`/models/m/${encodeURIComponent(hubIdOf(pasted))}`}>
            {pasted}
          </Button>
        )}
        <div className="grid max-w-xl gap-4 sm:grid-cols-2">
          <Field label={t("hub.sizeBy")}>
            <Select
              value={filters.size}
              onChange={(size) => change({ size })}
              options={[
                { value: "", label: t("hub.size.any") },
                ...Object.keys(HUB_SIZES).map((s) => ({ value: s, label: t(`hub.size.${s}`) })),
              ]}
            />
          </Field>
          <Field label={t("hub.sortBy")}>
            <Select
              value={filters.sort}
              onChange={(sort) => change({ sort })}
              options={HUB_SORTS.map((s) => ({ value: s, label: t(`hub.sort.${s}`) }))}
            />
          </Field>
        </div>
      </div>
      <Section title={t("hub.results")} description={t("hub.estimate")}>
        <HubResults query={search}>
          {(rows) => (
            <Card as="ul" padded={false} aria-label={t("hub.results")} className="overflow-hidden">
              {rows.map((row) => (
                <ModelRow key={row.repo} model={row} meta={meta(row)} status={row.status} />
              ))}
            </Card>
          )}
        </HubResults>
      </Section>
    </ModelsFrame>
  );
}
