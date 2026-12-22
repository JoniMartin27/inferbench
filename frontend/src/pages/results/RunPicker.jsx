// Elegir una prueba guardada para compararla.
import { useState } from "react";
import { SearchX } from "lucide-react";
import { useEngineName, useModelName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { formatDateTime, formatSpeed } from "../../lib/format.js";
import { EMPTY_FILTERS, filterRuns } from "../../lib/resultsList.js";
import { parseRun } from "../../lib/runs.js";
import { useHistory } from "../../state/queries.js";
import { Dialog, EmptyState, Meta, QueryState, SearchInput } from "../../ui/index.js";
import { useSummaries } from "./useSummaries.js";

function List({ history, exclude, query, onPick }) {
  const { t, lang } = useI18n();
  const modelName = useModelName();
  const engineName = useEngineName();
  const runs = history.map(parseRun);
  const { data: summaries = {}, isPending } = useSummaries(runs);
  // Sin respuestas no hay nada que comparar.
  const candidates = runs.filter(
    (r) => r.status !== "running" && !exclude.includes(r.id) && (isPending || summaries[r.id]?.answered > 0),
  );
  const rows = filterRuns(candidates, { ...EMPTY_FILTERS, q: query }, { model: modelName });
  const count = (
    <p role="status" className="sr-only">
      {t("results.compare.pickerCount", { n: rows.length })}
    </p>
  );
  if (!rows.length) {
    return (
      <div className="p-6">
        {count}
        <EmptyState icon={SearchX} title={t(candidates.length ? "results.filter.none" : "results.compare.pickerNone")} />
      </div>
    );
  }
  return (
    <>
      {count}
      <ul className="py-2">
        {rows.map((run) => (
          <li key={run.id}>
            <button
              type="button"
              onClick={() => onPick(run.id)}
              className="flex w-full items-center justify-between gap-4 px-6 py-3 text-left hover:bg-surface-2 focus-visible:-outline-offset-2"
            >
              <span className="min-w-0">
                <span className="block break-words font-semibold">
                  {[modelName(run.model), run.quant].filter(Boolean).join(" · ")}
                </span>
                <Meta className="text-sm">
                  {engineName(run.engine)}
                  {formatDateTime(run.ts, lang)}
                  {run.notes || null}
                </Meta>
              </span>
              <span className="shrink-0 tabular">{formatSpeed(summaries[run.id]?.speed, lang)}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

export function RunPicker({ open, onOpenChange, exclude, onPick }) {
  const { t } = useI18n();
  const history = useHistory();
  const [query, setQuery] = useState("");
  const change = (next) => {
    if (!next) setQuery("");
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={change} title={t("results.compare.pickerTitle")} size="lg" flush>
      <div className="border-b border-line px-6 pb-4 pt-1">
        <SearchInput autoFocus value={query} onChange={setQuery} label={t("results.filter.search")} />
      </div>
      <div className="h-[55vh] overflow-y-auto">
        <QueryState query={history}>
          {(rows) => (
            <List
              history={rows}
              exclude={exclude}
              query={query}
              onPick={(id) => {
                onPick(id);
                change(false);
              }}
            />
          )}
        </QueryState>
      </div>
    </Dialog>
  );
}
