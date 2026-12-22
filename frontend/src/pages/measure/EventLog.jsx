// Registro técnico: lo que va diciendo el backend, tal cual (en inglés).
import { useEffect, useRef } from "react";
import { useI18n } from "../../i18n/index.jsx";
import { formatBytes, formatMs } from "../../lib/format.js";
import { CodeBlock, Disclosure } from "../../ui/index.js";

function line(evt, lang) {
  switch (evt.type) {
    case "log":
      return evt.level === "info" || evt.level === "success" ? evt.text : `[${evt.level}] ${evt.text}`;
    case "engine.install":
    case "model.download":
      // Una línea por fase, no por cada trozo que baja.
      return evt.downloaded != null && evt.pct !== 100 && !/lookup|ready|done|retry/.test(evt.phase)
        ? null
        : [evt.type, evt.phase, evt.name, evt.size && formatBytes(evt.size, lang)].filter(Boolean).join(" ");
    case "engine.start":
      // Sin el binario: su ruta lleva el nombre de usuario del equipo.
      return `engine.start ${(evt.args ?? []).filter((a) => !/[\\/]/.test(a)).join(" ")}`;
    case "phase":
      if (evt.phase === "load") return `prompt ${evt.prompt}`;
      if (evt.phase === "ttft") return `ttft ${formatMs(evt.ttft_ms, lang)}`;
      if (evt.phase === "quality") {
        const failed = evt.failed?.length ? ` · failed: ${evt.failed.join(", ")}` : "";
        return `quality ${evt.score} (${evt.method})${failed}`;
      }
      return evt.phase === "sample" ? `sample ${evt.iter}/${evt.iters}` : null;
    case "result":
      return `result ${evt.result.prompt_id} ${evt.result.error || `${evt.result.tps} tok/s`}`;
    case "done":
      return evt.type && evt.run_id ? `done ${evt.run_id}` : null;
    default:
      return null;
  }
}

export function EventLog({ events }) {
  const { t, lang } = useI18n();
  const lines = events.map((e) => line(e, lang)).filter(Boolean);
  const box = useRef(null);
  const count = lines.length;
  useEffect(() => {
    const pre = box.current?.querySelector("pre");
    // Sigue el final salvo que se esté leyendo más arriba.
    if (pre && pre.scrollHeight - pre.scrollTop - pre.clientHeight < 80) pre.scrollTop = pre.scrollHeight;
  }, [count]);
  if (!count) return null;
  return (
    <Disclosure title={t("measure.live.log")} summary={t("measure.live.logSummary", { n: count })}>
      <div ref={box}>
        <CodeBlock label={t("measure.live.log")} maxHeight="max-h-72">
          {lines.join("\n")}
        </CodeBlock>
      </div>
    </Disclosure>
  );
}
