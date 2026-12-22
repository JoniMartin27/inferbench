import { useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Plus, Scale } from "lucide-react";
import { PromptName, useEngineName, useModelName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import {
  MAX_SERIES,
  METRIC_KEYS,
  assignSlots,
  differentHardware,
  fairStats,
  parseIds,
  seriesLabels,
} from "../../lib/compareRuns.js";
import { formatDateTime } from "../../lib/format.js";
import { summarizeRun } from "../../lib/runSummary.js";
import { promptsWithMixedVersions } from "../../lib/runs.js";
import { useCompareRuns } from "../../state/queries.js";
import { Button, Callout, EmptyState, ErrorState, Loading, Page, Section } from "../../ui/index.js";
import { CompareChart, Swatch } from "./CompareChart.jsx";
import { ComparedRuns, ConfigDiff, Verdicts } from "./CompareSections.jsx";
import { ExportButtons } from "./runActions.jsx";
import { RunPicker } from "./RunPicker.jsx";

function PromptNames({ ids }) {
  return ids.map((id, i) => (
    <span key={id}>
      {i > 0 && ", "}
      <PromptName id={id} />
    </span>
  ));
}

function Comparison({ details, missing, onRemove, addButton }) {
  const { t, lang } = useI18n();
  const modelName = useModelName();
  const engineName = useEngineName();
  const slotsRef = useRef({});

  const { summaries, mixed, fair } = useMemo(() => {
    const list = details.map(summarizeRun);
    const changed = promptsWithMixedVersions(details);
    return { summaries: list, mixed: changed, fair: fairStats(list, changed) };
  }, [details]);
  const labels = seriesLabels(summaries, {
    model: modelName,
    engine: engineName,
    date: (ts) => formatDateTime(ts, lang),
  });
  slotsRef.current = assignSlots(slotsRef.current, summaries.filter((s) => !fair.silent.includes(s.id)).map((s) => s.id));
  const slots = slotsRef.current;
  // Sin preguntas en común no hay medias justas: cada una enseña las suyas.
  const own = Object.fromEntries(summaries.map((s) => [s.id, s]));
  const [beforeMixed, afterMixed] = t("results.compare.mixed", { list: "\u0000" }).split("\u0000");
  const silent = fair.silent.map((id) => labels[id]).join(", ");

  return (
    <>
      <Section title={t("results.compare.verdict")}>
        {fair.shared.length > 0 ? (
          <Verdicts stats={fair.stats} labels={labels} slots={slots} shared={fair.shared} />
        ) : (
          <Callout tone="warn">{t("results.compare.noShared")}</Callout>
        )}
        {mixed.length > 0 && (
          <Callout tone="warn">
            {beforeMixed}
            <strong>
              <PromptNames ids={mixed} />
            </strong>
            {afterMixed}
          </Callout>
        )}
        {differentHardware(summaries) && <Callout tone="warn">{t("results.compare.hardware")}</Callout>}
        {silent && <Callout>{t("results.compare.silent", { list: silent })}</Callout>}
        {missing > 0 && <Callout>{t("results.compare.missing", { n: missing })}</Callout>}
      </Section>

      <Section title={t("results.compare.tests")} actions={addButton}>
        <ComparedRuns
          summaries={summaries}
          stats={fair.shared.length ? fair.stats : own}
          labels={labels}
          slots={slots}
          onRemove={onRemove}
        />
      </Section>

      <Section
        title={t("results.compare.charts")}
        description={summaries.length - fair.silent.length > MAX_SERIES ? t("results.compare.chartsLimit", { max: MAX_SERIES }) : null}
      >
        {/* La leyenda, junto a las gráficas: la tabla de arriba puede haber salido de la vista. */}
        <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
          {summaries
            .filter((s) => slots[s.id] !== undefined)
            .map((s) => (
              <li key={s.id} className="flex items-center gap-2">
                <Swatch slot={slots[s.id]} />
                {labels[s.id]}
              </li>
            ))}
        </ul>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {METRIC_KEYS.map((metric) => (
            <CompareChart key={metric} metric={metric} summaries={summaries} labels={labels} slots={slots} />
          ))}
        </div>
      </Section>

      <Section title={t("results.compare.config")}>
        <ConfigDiff summaries={summaries} labels={labels} />
      </Section>
    </>
  );
}

export default function ComparePage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const [picking, setPicking] = useState(false);
  const ids = parseIds(params.get("ids"));
  const query = useCompareRuns(ids);
  // Al quitar una, lo ya cargado sigue en pantalla mientras llega la respuesta nueva.
  const previous = useRef([]);
  if (query.data) previous.current = query.data;
  const kept = previous.current.filter((d) => ids.includes(d.run.id));
  const details = useMemo(() => query.data ?? kept, [query.data, kept.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const setIds = (next) => setParams(next.length ? { ids: next.join(",") } : {}, { replace: true });

  const table = useRef(null);
  const remove = (id) => {
    setIds(ids.filter((x) => x !== id));
    // La fila desaparece: el foco pasa al apartado que la contenía.
    setTimeout(() => table.current?.focus());
  };
  const add = (primary) => (
    <Button variant={primary ? "primary" : "secondary"} size={primary ? "md" : "sm"} icon={Plus} onClick={() => setPicking(true)}>
      {t("results.compare.add")}
    </Button>
  );

  let body;
  if (query.error && !details.length) body = <ErrorState error={query.error} onRetry={query.refetch} />;
  else if (ids.length && !details.length && !query.data) body = <Loading />;
  else if (details.length < 2) {
    body = (
      <EmptyState
        icon={Scale}
        title={t(details.length ? "results.compare.fewOne" : "results.compare.few")}
        action={add(true)}
      >
        {t("results.compare.fewBody")}
      </EmptyState>
    );
  } else {
    const missing = query.data ? ids.length - query.data.length : 0;
    body = <Comparison details={details} missing={missing} onRemove={remove} addButton={add(false)} />;
  }

  return (
    <Page
      title={t("results.compare.title")}
      lead={t("results.compare.lead")}
      back={{ to: "/results", label: t("results.title") }}
      actions={details.length > 1 && <ExportButtons ids={ids} size="md" />}
    >
      <div ref={table} tabIndex={-1} className="flex flex-col gap-8 outline-none">
        {body}
      </div>
      <RunPicker open={picking} onOpenChange={setPicking} exclude={ids} onPick={(id) => setIds([...ids, id])} />
    </Page>
  );
}
