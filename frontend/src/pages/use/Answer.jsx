// Una vuelta de la conversación. Lo que escribe el modelo se pinta siempre como texto: nada de
// lo que devuelva puede convertirse en HTML.
import { RotateCcw } from "lucide-react";
import { useModelName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { chatFailure, parseBlocks, parseInline, splitThinking } from "../../lib/chat.js";
import { humanizeError } from "../../lib/errors.js";
import { formatNumber, formatSpeed } from "../../lib/format.js";
import { Button, Callout, CodeBlock, CopyButton, Disclosure, Meta, Mono } from "../../ui/index.js";
import { Elapsed } from "./Elapsed.jsx";

function Inline({ text }) {
  return parseInline(text).map((part, i) => {
    if (part.type === "code") return <Mono key={i} className="rounded bg-surface-2 px-1 py-0.5">{part.text}</Mono>;
    if (part.type === "bold") return <strong key={i}>{part.text}</strong>;
    return part.text;
  });
}

function RichText({ text }) {
  const { t } = useI18n();
  return parseBlocks(text).map((block, i) => {
    if (block.type === "code") {
      return (
        <div key={i} className="overflow-hidden rounded-xl border border-line">
          <div className="flex items-center justify-between gap-3 bg-surface-2 py-1 pl-4 pr-1 text-sm text-muted">
            {block.lang || t("use.chat.code")}
            <CopyButton text={block.text} label={t("use.chat.copyCode")} />
          </div>
          <CodeBlock wrap={false} label={t("use.chat.code")} className="!rounded-none !border-0">
            {block.text}
          </CodeBlock>
        </div>
      );
    }
    return (
      <p key={i} className={block.type === "heading" ? "text-lg font-semibold" : "whitespace-pre-wrap break-words"}>
        <Inline text={block.text} />
      </p>
    );
  });
}

function Reply({ answer }) {
  const { t } = useI18n();
  const { thinking, text } = splitThinking(answer.text);
  return (
    <>
      {thinking && (
        <Disclosure title={t("use.chat.thinking")}>
          <p className="whitespace-pre-wrap break-words text-muted">{thinking}</p>
        </Disclosure>
      )}
      {text ? <RichText text={text} /> : <p className="text-muted">{t("use.chat.emptyAnswer")}</p>}
      {answer.cut && <p className="text-sm text-warn">{t("use.chat.cut")}</p>}
    </>
  );
}

// pending: { since } si es la que se está contestando. onRetry: solo en la última.
export function Turn({ turn, pending, currentModel, onRetry }) {
  const { t, lang } = useI18n();
  const modelName = useModelName();
  const { answer, error, stopped, user } = turn;
  const failure = error && chatFailure(error);
  return (
    <div className="flex flex-col gap-4">
      <div className="max-w-[85%] self-end rounded-2xl rounded-br-md bg-surface-2 px-4 py-2.5">
        <span className="sr-only">{t("use.chat.you")}: </span>
        <p className="whitespace-pre-wrap break-words">{user}</p>
      </div>
      <div className="flex max-w-prose flex-col gap-3">
        <span className="sr-only">{modelName(answer?.model ?? currentModel)}: </span>
        {pending && (
          <p className="flex items-center gap-2 text-muted">
            <span aria-hidden className="h-2 w-2 animate-pulse rounded-full bg-accent" />
            {t("use.chat.writing")} <Elapsed since={pending.since} />
          </p>
        )}
        {answer && <Reply answer={answer} />}
        {!pending && stopped && <p className="text-muted">{t("use.chat.stopped")}</p>}
        {error && (
          <Callout tone="bad">{failure ? t(`use.chat.failure.${failure}`) : humanizeError(new Error(error), t)}</Callout>
        )}
        {!pending && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            {answer?.text && <CopyButton text={splitThinking(answer.text).text} label={t("use.chat.copy")} />}
            {onRetry && (
              <Button size="sm" variant={answer ? "ghost" : "secondary"} icon={RotateCcw} onClick={onRetry}>
                {t(answer ? "use.chat.again" : "use.chat.retry")}
              </Button>
            )}
            {answer && (
              <Meta>
                {answer.tps && formatSpeed(answer.tps, lang)}
                {answer.tokens && t("use.chat.tokens", { n: formatNumber(answer.tokens, lang) })}
                {answer.model && answer.model !== currentModel && modelName(answer.model)}
              </Meta>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
