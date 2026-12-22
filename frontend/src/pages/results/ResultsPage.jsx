import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { ClipboardList, Gauge, Scale, SearchX, Trash2 } from "lucide-react";
import { useEngineName, useModelName } from "../../components/domain.jsx";
import { useT } from "../../i18n/index.jsx";
import {
  EMPTY_FILTERS,
  filterRuns,
  filtersFromParams,
  groupRuns,
  isFiltering,
  paramsFromFilters,
  sortGroups,
} from "../../lib/resultsList.js";
import { parseRun } from "../../lib/runs.js";
import { useDraft } from "../../state/prefs.jsx";
import { useHistory } from "../../state/queries.js";
import { Button, Callout, EmptyState, Page, QueryState, useStickyBar } from "../../ui/index.js";
import { Filters } from "./Filters.jsx";
import { ExportButtons, useRemoveRuns } from "./runActions.jsx";
import { RunsTable } from "./RunsTable.jsx";
import { useSummaries } from "./useSummaries.js";

const PAGE = 20;

// Los filtros viven en la dirección, menos lo que se está escribiendo: el enrutador actualiza la
// dirección sin prisa y un campo atado a ella pierde letras. Se apunta al dejar de teclear.
function useFilters() {
  const [params, setParams] = useSearchParams();
  const inUrl = filtersFromParams(params);
  const [q, setQ] = useState(inUrl.q);
  const written = useRef(inUrl.q);
  const timer = useRef();
  const write = (next) => {
    clearTimeout(timer.current);
    written.current = next.q;
    setParams(paramsFromFilters(next), { replace: true });
  };
  useEffect(() => {
    if (inUrl.q === written.current) return;
    written.current = inUrl.q; // la dirección ha cambiado por otra vía, como el menú
    setQ(inUrl.q);
  }, [inUrl.q]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const change = (next) => {
    setQ(next.q);
    if (next.q && next.q !== q) {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => write(next), 300);
    } else write(next);
  };
  return [{ ...inUrl, q }, change];
}

// Siempre a la vista mientras haya algo elegido.
function SelectionBar({ ids, onClear, onRemove }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const bar = useStickyBar();
  const remove = async () => {
    setBusy(true);
    await onRemove();
    setBusy(false);
  };
  return (
    <div
      ref={bar}
      role="group"
      aria-label={t("results.bar.label")}
      className="sticky bottom-4 z-10 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl border border-control bg-surface px-5 py-3 shadow-xl"
    >
      <p role="status" className="font-semibold">
        {t("results.bar.selected", { n: ids.length })}
      </p>
      <div className="flex flex-1 flex-wrap items-start justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onClear}>
          {t("results.bar.clear")}
        </Button>
        <Button size="sm" variant="danger" icon={Trash2} loading={busy} onClick={remove}>
          {t("results.remove.action")}
        </Button>
        <ExportButtons ids={ids} />
        <Button
          size="sm"
          variant="primary"
          icon={Scale}
          to={`/results/compare?ids=${ids.join(",")}`}
          blocked={ids.length < 2 && t("results.bar.needTwo")}
        >
          {t("results.bar.compare")}
        </Button>
      </div>
    </div>
  );
}

function RunList({ history }) {
  const t = useT();
  const modelName = useModelName();
  const engineName = useEngineName();
  const [filters, changeFilters] = useFilters();
  const [limit, setLimit] = useState(PAGE);
  const [picked, setPicked] = useDraft("results.selection", []);
  const count = useRef(null);
  const list = useRef(null);
  const removeRuns = useRemoveRuns();

  const runs = useMemo(() => history.map(parseRun), [history]);
  const summaries = useSummaries(runs);
  const figures = summaries.data ?? {};
  const names = { model: modelName, engine: engineName };
  const matching = filterRuns(runs, filters, names);
  const groups = sortGroups(groupRuns(matching), filters.sort, figures, names);
  const shown = groups.slice(0, limit);

  // Lo elegido se recuerda al ir a ver una prueba y volver; lo que ya no existe se olvida.
  const deletable = new Set(runs.filter((r) => r.status !== "running").map((r) => r.id));
  const selected = new Set(picked.filter((id) => deletable.has(id)));
  const select = (ids, on) =>
    setPicked(on ? [...new Set([...selected, ...ids])] : [...selected].filter((id) => !ids.includes(id)));

  const setFilters = (next) => {
    setLimit(PAGE);
    changeFilters(next);
  };
  const showMore = () => {
    const first = shown.length;
    setLimit(limit + PAGE);
    // El botón puede desaparecer: el foco sigue en la primera de las nuevas.
    setTimeout(() => {
      const bodies = list.current?.querySelectorAll("tbody > tr:first-child th a, tbody > tr:first-child th button");
      bodies?.[first]?.focus();
    });
  };
  const clear = () => {
    setPicked([]);
    count.current?.focus();
  };
  const remove = async () => {
    const removed = await removeRuns([...selected]);
    if (!removed?.length) return;
    select(removed, false);
    // La fila y la barra ya no están: el foco pasa al recuento, que dice cuántas quedan.
    setTimeout(() => count.current?.focus());
  };

  return (
    <div className="flex flex-col gap-5">
      <Filters runs={runs} filters={filters} onChange={setFilters} />
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
        <p ref={count} tabIndex={-1} role="status" className="font-semibold">
          {isFiltering(filters)
            ? t("results.list.countFiltered", { n: matching.length, total: runs.length })
            : t("results.list.count", { n: runs.length })}
        </p>
        {isFiltering(filters) && (
          <Button size="sm" onClick={() => setFilters({ ...EMPTY_FILTERS, sort: filters.sort })}>
            {t("results.filter.clear")}
          </Button>
        )}
      </div>
      {summaries.error && (
        <Callout
          tone="warn"
          actions={
            <Button size="sm" onClick={() => summaries.refetch()}>
              {t("common.retry")}
            </Button>
          }
        >
          {t("results.list.figuresError")}
        </Callout>
      )}
      {matching.length === 0 ? (
        <EmptyState icon={SearchX} title={t("results.filter.none")}>
          {t("results.filter.noneHint")}
        </EmptyState>
      ) : (
        <div ref={list} className="flex flex-col gap-4">
          <RunsTable groups={shown} summaries={figures} selected={selected} onSelect={select} forceOpen={isFiltering(filters)} />
          {groups.length > shown.length && (
            <Button className="self-center" onClick={showMore}>
              {t("results.list.more", { n: Math.min(PAGE, groups.length - shown.length) })}
            </Button>
          )}
        </div>
      )}
      {selected.size > 0 && <SelectionBar ids={[...selected]} onClear={clear} onRemove={remove} />}
    </div>
  );
}

export default function ResultsPage() {
  const t = useT();
  const history = useHistory();
  const measure = (
    <Button variant="primary" icon={Gauge} to="/measure">
      {t("results.measure")}
    </Button>
  );
  return (
    <Page title={t("results.title")} lead={t("results.lead")} actions={history.data?.length > 0 && measure}>
      <QueryState
        query={history}
        empty={(rows) =>
          !rows.length && (
            <EmptyState icon={ClipboardList} title={t("results.empty.title")} action={measure}>
              {t("results.empty.body")}
            </EmptyState>
          )
        }
      >
        {(rows) => <RunList history={rows} />}
      </QueryState>
    </Page>
  );
}
