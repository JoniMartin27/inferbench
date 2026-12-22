// Barra de filtros. Lo elegido vive en la dirección: se puede volver atrás y sigue igual.
import { useEngineName, useModelName } from "../../components/domain.jsx";
import { useT } from "../../i18n/index.jsx";
import { RUN_STATUS_TONE } from "../../lib/domain.js";
import { SORTS, distinct } from "../../lib/resultsList.js";
import { SearchInput, Select } from "../../ui/index.js";

function Filter({ label, value, onChange, options, className = "" }) {
  return (
    <div className={`min-w-40 flex-1 sm:flex-none ${className}`}>
      <Select aria-label={label} value={value} onChange={onChange} options={options} />
    </div>
  );
}

export function Filters({ runs, filters, onChange }) {
  const t = useT();
  const modelName = useModelName();
  const engineName = useEngineName();
  const set = (key) => (value) => onChange({ ...filters, [key]: value });
  const named = (key, name) =>
    distinct(runs, key)
      .map((value) => ({ value, label: name(value) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  const present = new Set(runs.map((r) => r.status));
  return (
    <div role="search" aria-label={t("results.filter.label")} className="flex flex-wrap gap-3">
      <SearchInput
        className="w-full min-w-60 lg:w-auto lg:flex-1"
        label={t("results.filter.search")}
        value={filters.q}
        onChange={set("q")}
      />
      <Filter
        label={t("results.filter.model")}
        value={filters.model}
        onChange={set("model")}
        className="lg:max-w-48"
        options={[{ value: "", label: t("results.filter.anyModel") }, ...named("model", modelName)]}
      />
      <Filter
        label={t("results.filter.status")}
        value={filters.status}
        onChange={set("status")}
        options={[
          { value: "", label: t("results.filter.anyStatus") },
          ...Object.keys(RUN_STATUS_TONE)
            .filter((s) => present.has(s) || s === filters.status)
            .map((s) => ({ value: s, label: t(`domain.runStatus.${s}`) })),
        ]}
      />
      <Filter
        label={t("results.filter.engine")}
        value={filters.engine}
        onChange={set("engine")}
        options={[{ value: "", label: t("results.filter.anyEngine") }, ...named("engine", engineName)]}
      />
      <Filter
        label={t("results.filter.sort")}
        value={filters.sort}
        onChange={set("sort")}
        options={SORTS.map((s) => ({ value: s, label: t(`results.sort.${s}`) }))}
      />
    </div>
  );
}
