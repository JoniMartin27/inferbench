// Lo que pasó en cada pregunta. Cada fila se abre: respuesta tal cual y cómo se puntuó.
import { Fragment, useId, useState } from "react";
import { PromptName, Score } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { PROMPTS } from "../../lib/domain.js";
import { NO_DATA, formatGb, formatMs, formatNumber, formatSpeed } from "../../lib/format.js";
import { OUTPUT_LIMIT, failureOf } from "../../lib/runSummary.js";
import { Badge, CodeBlock, Meta, Mono, Term, cx } from "../../ui/index.js";
import { RowToggle, TableFrame, Td, Th } from "./table.jsx";

const known = (id) => PROMPTS.some((p) => p.id === id);
const SCORERS = ["checks", "checklist", "code-exec", "heuristic", "llm:self", "llm:api"];

function Margin({ value }) {
  const { lang } = useI18n();
  if (value == null) return null;
  return <span className="text-sm text-muted"> ±{formatNumber(value, lang, value < 10 ? 1 : 0)}</span>;
}

function Detail({ item }) {
  const { t, lang } = useI18n();
  const failure = failureOf(item.error);
  const question = known(item.prompt) ? t(`domain.prompt.name.${item.prompt}`) : item.prompt;
  if (item.error) {
    return (
      <div className="flex max-w-prose flex-col gap-3">
        <p>{t(`results.failure.${failure ?? "other"}`)}</p>
        <div>
          <p className="mb-1.5 text-sm font-semibold">{t("results.run.technical")}</p>
          <CodeBlock label={t("results.run.technical")} maxHeight="max-h-40">{item.error}</CodeBlock>
        </div>
      </div>
    );
  }
  const scorer = SCORERS.includes(item.scorer) ? item.scorer : "unknown";
  return (
    <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
      <div className="min-w-0">
        <h3 className="mb-2 font-semibold">{t("results.answer.title")}</h3>
        {item.output ? (
          <CodeBlock label={t("results.answer.label", { question })}>{item.output}</CodeBlock>
        ) : (
          <p className="text-muted">{t("results.answer.none")}</p>
        )}
        {item.output.length >= OUTPUT_LIMIT && (
          <p className="mt-1.5 text-sm text-muted">{t("results.answer.cut", { n: formatNumber(OUTPUT_LIMIT, lang) })}</p>
        )}
      </div>
      <div className="flex min-w-0 max-w-prose flex-col gap-3">
        <h3 className="-mb-1 font-semibold">{t("results.answer.scoring")}</h3>
        {known(item.prompt) && <p>{t(`domain.prompt.desc.${item.prompt}`)}</p>}
        <p>{t(`results.scorer.${scorer}`)}</p>
        <Meta className="text-sm">
          {item.version != null && t("results.answer.version", { n: item.version })}
          {item.samples && t("results.answer.samples", { n: item.samples })}
          {item.tokens && t("results.answer.tokens", { n: formatNumber(item.tokens, lang) })}
          {item.prefill && t("results.answer.prefill", { value: formatSpeed(item.prefill, lang) })}
        </Meta>
      </div>
    </div>
  );
}

export function Questions({ items, cloud }) {
  const { t, lang } = useI18n();
  const base = useId();
  const [open, setOpen] = useState({});
  const top = Math.max(...items.map((i) => i.speed ?? 0));
  return (
    <TableFrame label={t("results.run.questionsTable")}>
      <thead>
        <tr className="border-b border-line">
          <Th>{t("results.run.question")}</Th>
          <Th>
            <Term k="score">{t("results.list.score")}</Term>
          </Th>
          <Th>
            <Term k="speed">{t("results.list.speed")}</Term>
          </Th>
          <Th right>
            <Term k="ttft">{t("results.compare.metric.ttft")}</Term>
          </Th>
          {!cloud && (
            <Th right>
              <Term k="vram">{t("results.run.memory")}</Term>
            </Th>
          )}
        </tr>
      </thead>
      <tbody>
        {items.map((item, i) => {
          const isOpen = !!open[item.prompt];
          const id = `${base}-${i}`;
          return (
            <Fragment key={item.prompt}>
              <tr className={cx(!isOpen && "border-b border-line last:border-0")}>
                <Td rowHeader>
                  <RowToggle open={isOpen} controls={id} onToggle={() => setOpen((o) => ({ ...o, [item.prompt]: !isOpen }))}>
                    <PromptName id={item.prompt} />
                  </RowToggle>
                </Td>
                <Td className="whitespace-nowrap">
                  {item.error ? <Badge tone="bad">{t("results.run.noAnswer")}</Badge> : <Score value={item.score} />}
                </Td>
                <Td className="whitespace-nowrap tabular">
                  {item.speed != null && (
                    <span aria-hidden className="mr-2 inline-block h-1.5 w-12 overflow-hidden rounded-full bg-surface-2 align-middle">
                      <span className="block h-full rounded-full bg-control" style={{ width: `${(100 * item.speed) / top}%` }} />
                    </span>
                  )}
                  {formatSpeed(item.speed, lang)}
                  <Margin value={item.speedMargin} />
                </Td>
                <Td right className="whitespace-nowrap">
                  {item.ttft == null ? NO_DATA : formatMs(item.ttft, lang)}
                </Td>
                {!cloud && (
                  <Td right className="whitespace-nowrap">
                    {formatGb(item.vram, lang)}
                  </Td>
                )}
              </tr>
              {isOpen && (
                <tr id={id} className="border-b border-line last:border-0">
                  <td colSpan={cloud ? 4 : 5} className="px-4 pb-6 pt-1 sm:pl-[42px]">
                    <Detail item={item} />
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </TableFrame>
  );
}

// Lista de preguntas con su nota, para una frase: «Escribir código (20), Extraer datos (0)».
export function QuestionList({ items, scores = true }) {
  const { lang } = useI18n();
  return items.map((item, i) => (
    <Fragment key={item.prompt}>
      {i > 0 && ", "}
      {known(item.prompt) ? <PromptName id={item.prompt} /> : <Mono>{item.prompt}</Mono>}
      {scores && ` (${formatNumber(item.score, lang)})`}
    </Fragment>
  ));
}
