import { useEffect, useRef } from "react";
import { ScrollText } from "lucide-react";
import { useI18n } from "../../i18n/index.jsx";
import { useEngineLogs } from "../../state/queries.js";
import { CodeBlock, CopyButton, Dialog, EmptyState, QueryState } from "../../ui/index.js";

// Lo último es lo que importa: se abre por el final, y sigue ahí mientras no se suba.
function Log({ text, label }) {
  const box = useRef(null);
  const stick = useRef(true);
  useEffect(() => {
    const pre = box.current?.querySelector("pre");
    if (!pre) return undefined;
    if (stick.current) pre.scrollTop = pre.scrollHeight;
    const onScroll = () => {
      stick.current = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40;
    };
    pre.addEventListener("scroll", onScroll);
    return () => pre.removeEventListener("scroll", onScroll);
  }, [text]);
  return (
    <div ref={box}>
      <CodeBlock label={label} maxHeight="max-h-[55vh]">
        {text}
      </CodeBlock>
    </div>
  );
}

export function LogsDialog({ engine, onClose }) {
  const { t } = useI18n();
  const logs = useEngineLogs(engine.meta.id);
  const text = logs.data?.logs?.trimEnd() ?? "";
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      size="lg"
      title={t("engines.logs.title", { engine: engine.meta.name })}
      description={t("engines.logs.description")}
      footer={text && <CopyButton size="md" text={text} label={t("engines.logs.copy")} />}
    >
      <QueryState
        query={logs}
        empty={() =>
          !text && (
            <EmptyState icon={ScrollText} title={t("engines.logs.empty")}>
              {t("engines.logs.emptyHint")}
            </EmptyState>
          )
        }
      >
        {() => <Log text={text} label={t("engines.logs.label")} />}
      </QueryState>
    </Dialog>
  );
}
