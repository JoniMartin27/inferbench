// Tabla de pruebas. Las de una misma comparación de versiones van juntas bajo una fila.
import { useId, useState } from "react";
import { Scale } from "lucide-react";
import { QuantName, RunStatus, Score, useEngineName, useModelName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { NO_DATA, formatDateTime, formatNumber, formatSpeed } from "../../lib/format.js";
import { rangeOf } from "../../lib/resultsList.js";
import { Badge, Button, Checkbox, Meta, Term, TextLink, cx } from "../../ui/index.js";
import { StopButton } from "./runActions.jsx";
import { RowToggle, TableFrame, Td, Th } from "./table.jsx";

const compareUrl = (runs) => `/results/compare?ids=${runs.map((r) => r.id).join(",")}`;

function RunState({ run, summary }) {
  const { t } = useI18n();
  // «Terminada» no puede tapar que no respondió nada.
  if (summary?.outcome === "nothing") return <Badge tone="bad">{t("results.list.nothing")}</Badge>;
  const incomplete = summary?.answered > 0 && summary.answered < summary.total;
  return (
    <span className="inline-flex flex-col gap-0.5">
      <RunStatus status={run.status} />
      {incomplete && (
        <span className="text-sm text-muted">
          {t("results.list.answered", { n: summary.answered, total: summary.total })}
        </span>
      )}
    </span>
  );
}

function RunRow({ run, summary, name, inSweep, selected, onSelect }) {
  const { t, lang } = useI18n();
  const engineName = useEngineName();
  const running = run.status === "running";
  const date = formatDateTime(run.ts, lang);
  const spoken = [name, run.quant, date].filter(Boolean).join(", ");
  return (
    <tr className={cx("border-b border-line last:border-0", selected && "bg-accent-soft")}>
      <Td className="w-px !pr-0">
        <Checkbox
          hideLabel
          label={t("results.list.pickRun", { name: spoken })}
          checked={selected}
          onChange={(on) => onSelect([run.id], on)}
          disabled={running}
        />
      </Td>
      <Td rowHeader className={inSweep && "pl-10"}>
        <TextLink to={`/results/${run.id}`} className="!text-fg !decoration-control hover:!decoration-accent">
          {inSweep ? run.quant || t("results.noVersion") : name}
        </TextLink>
        {/* En estrecho, la versión y el estado no tienen columna propia. */}
        <div className="flex flex-col items-start gap-1 text-sm">
          {!inSweep && run.quant && <span className="md:hidden">{run.quant}</span>}
          <Meta>
            {!inSweep && engineName(run.engine)}
            {date}
            {(!inSweep && run.notes) || null}
          </Meta>
          <span className="md:hidden">
            <RunState run={run} summary={summary} />
          </span>
        </div>
      </Td>
      <Td className="hidden md:table-cell">
        <QuantName quant={run.quant} />
      </Td>
      <Td className="hidden md:table-cell">
        <RunState run={run} summary={summary} />
      </Td>
      {running ? (
        <Td colSpan={2} right>
          <span className="inline-flex flex-wrap justify-end gap-2">
            <Button size="sm" to="/measure/live">
              {t("results.list.progress")}
            </Button>
            <StopButton id={run.id} inSweep={!!run.sweepId} />
          </span>
        </Td>
      ) : (
        <>
          <Td right className="whitespace-nowrap">{formatSpeed(summary?.speed, lang)}</Td>
          <Td right className="whitespace-nowrap">
            <Score value={summary?.score} bar={false} />
          </Td>
        </>
      )}
    </tr>
  );
}

function SweepRow({ group, summaries, name, open, onToggle, controls, selected, onSelect }) {
  const { t, lang } = useI18n();
  const engineName = useEngineName();
  const { runs } = group;
  const ids = runs.filter((r) => r.status !== "running").map((r) => r.id);
  const picked = ids.filter((id) => selected.has(id)).length;
  const range = (key, unit) => {
    const r = rangeOf(runs, summaries, key);
    if (!r) return NO_DATA;
    const [from, to] = r.map((v) => formatNumber(v, lang));
    return (
      <>
        {from === to ? to : t("results.list.range", { from, to })}
        <span className="text-muted">{unit}</span>
      </>
    );
  };
  return (
    <tr className="border-b border-line">
      <Td className="w-px !pr-0">
        <Checkbox
          hideLabel
          label={t("results.list.pickRun", { name: `${name}, ${t("results.list.sweep", { n: runs.length })}` })}
          checked={picked === ids.length && picked > 0 ? true : picked > 0 ? "indeterminate" : false}
          onChange={(on) => onSelect(ids, on)}
        />
      </Td>
      <Td rowHeader>
        <RowToggle open={open} onToggle={onToggle} controls={controls} label={t("results.list.sweepToggle", { name })}>
          {name}
        </RowToggle>
        <div className="pl-[26px]">
          <Meta className="text-sm">
            {t("results.list.sweep", { n: runs.length })}
            {engineName(runs[0].engine)}
            {formatDateTime(Math.max(...runs.map((r) => r.ts)), lang)}
          </Meta>
        </div>
        <div className="mt-2 pl-[26px] md:hidden">
          <Button size="sm" icon={Scale} to={compareUrl(runs)}>
            {t("results.bar.compare")}
          </Button>
        </div>
      </Td>
      <Td className="hidden text-muted md:table-cell">{runs.map((r) => r.quant).filter(Boolean).join(", ")}</Td>
      <Td className="hidden md:table-cell">
        <Button size="sm" icon={Scale} to={compareUrl(runs)}>
          {t("results.bar.compare")}
        </Button>
      </Td>
      <Td right className="whitespace-nowrap">{range("speed", " tok/s")}</Td>
      <Td right className="whitespace-nowrap">{range("score", "/100")}</Td>
    </tr>
  );
}

// selected: Set de ids. onSelect(ids, bool).
export function RunsTable({ groups, summaries, selected, onSelect, forceOpen }) {
  const { t } = useI18n();
  const base = useId();
  const modelName = useModelName();
  const [open, setOpen] = useState({});
  const shown = groups.flatMap((g) => g.runs).filter((r) => r.status !== "running").map((r) => r.id);
  const picked = shown.filter((id) => selected.has(id)).length;
  return (
    <TableFrame label={t("results.list.caption")}>
      <thead>
        <tr className="border-b border-line">
          <Td className="w-px !pr-0">
            <Checkbox
              hideLabel
              label={t("results.list.pickShown")}
              checked={picked === shown.length && picked > 0 ? true : picked > 0 ? "indeterminate" : false}
              onChange={(on) => onSelect(shown, on)}
            />
          </Td>
          <Th>{t("results.list.test")}</Th>
          <Th className="hidden md:table-cell">
            <Term k="quant">{t("results.list.version")}</Term>
          </Th>
          <Th className="hidden md:table-cell">{t("results.list.status")}</Th>
          <Th right>
            <Term k="speed">{t("results.list.speed")}</Term>
          </Th>
          <Th right>
            <Term k="score">{t("results.list.score")}</Term>
          </Th>
        </tr>
      </thead>
      {groups.map((group, i) => {
        const name = modelName(group.runs[0].model);
        const isOpen = open[group.key] ?? (forceOpen || group.runs.some((r) => r.status === "running"));
        const id = `${base}-${i}`;
        const rows = group.runs.map((run) => (
          <RunRow
            key={run.id}
            run={run}
            name={name}
            summary={summaries[run.id]}
            inSweep={!!group.sweep}
            selected={selected.has(run.id)}
            onSelect={onSelect}
          />
        ));
        if (!group.sweep) {
          return (
            <tbody key={group.key} className="border-b border-line last:border-0">
              {rows}
            </tbody>
          );
        }
        return [
          <tbody key={group.key} className="border-b border-line">
            <SweepRow
              group={group}
              name={name}
              summaries={summaries}
              open={isOpen}
              controls={id}
              onToggle={() => setOpen((o) => ({ ...o, [group.key]: !isOpen }))}
              selected={selected}
              onSelect={onSelect}
            />
          </tbody>,
          isOpen && (
            <tbody key={`${group.key}-runs`} id={id} className="border-b border-line">
              {rows}
            </tbody>
          ),
        ];
      })}
    </TableFrame>
  );
}
