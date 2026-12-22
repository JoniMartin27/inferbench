import { useState } from "react";
import { Plug } from "lucide-react";
import { API_BASE } from "../../api/client.js";
import { useT } from "../../i18n/index.jsx";
import { ModuleOff } from "../../layout/Shell.jsx";
import { EXAMPLE_LANGS, MCP_TOOLS, chatExamples, mcpConfig, mcpUrl } from "../../lib/connect.js";
import { useModules } from "../../state/modules.jsx";
import { useServe } from "../../state/serve.js";
import {
  Button,
  Callout,
  Card,
  CodeBlock,
  CopyButton,
  Disclosure,
  EmptyState,
  Mono,
  Section,
  Segmented,
  Term,
} from "../../ui/index.js";
import { UseFrame } from "./UseFrame.jsx";

function CopyRow({ label, value, note, copyLabel }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line py-2 last:border-0">
      <dt className="w-24 shrink-0 text-muted">{label}</dt>
      <dd className="flex min-w-0 flex-1 items-center gap-3">
        <span className="min-w-0 break-all">
          <Mono>{value}</Mono>
          {note && <span className="ml-2 text-sm text-muted">{note}</span>}
        </span>
        <span className="ml-auto">
          <CopyButton iconOnly text={value} label={copyLabel} />
        </span>
      </dd>
    </div>
  );
}

function Api() {
  const t = useT();
  const { status, ready, loading } = useServe();
  const [lang, setLang] = useState(EXAMPLE_LANGS[0]);
  if (!ready) {
    return (
      <EmptyState
        icon={Plug}
        title={t("use.connect.api.off")}
        action={!loading && <Button variant="primary" to="/use">{t("use.connect.api.load")}</Button>}
      >
        {t(loading ? "use.connect.api.loadingBody" : "use.connect.api.offBody")}
      </EmptyState>
    );
  }
  const { endpoint, model_id: model, modality } = status;
  const example = chatExamples({ endpoint, model, question: t("use.connect.api.question") })[lang];
  return (
    <Card className="flex flex-col gap-5">
      <div>
        <p>{t("use.connect.api.body")}</p>
        <dl className="mt-2">
          <CopyRow label={<Term k="endpoint">{t("use.connect.api.url")}</Term>} value={endpoint} copyLabel={t("use.connect.api.copyUrl")} />
          <CopyRow label={t("use.connect.api.key")} value="local" note={t("use.connect.api.keyNote")} copyLabel={t("use.connect.api.copyKey")} />
          <CopyRow label={t("use.connect.api.model")} value={model} copyLabel={t("use.connect.api.copyModel")} />
        </dl>
        <p className="mt-2 text-sm text-muted">{t("use.connect.api.stays")}</p>
      </div>
      {modality === "image" ? (
        <p>{t("use.connect.api.imageBody")}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <h3 className="font-semibold">{t("use.connect.api.example")}</h3>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Segmented
              label={t("use.connect.api.exampleLang")}
              value={lang}
              onChange={setLang}
              options={EXAMPLE_LANGS.map((l) => ({ value: l, label: t(`use.connect.api.lang.${l}`) }))}
            />
            <CopyButton text={example} label={t("use.connect.api.copyExample")} />
          </div>
          <CodeBlock wrap={false} label={t("use.connect.api.example")}>{example}</CodeBlock>
        </div>
      )}
    </Card>
  );
}

function Mcp() {
  const t = useT();
  // La app de escritorio sabe dónde está su programa; el navegador, no.
  const command = window.inferbench?.mcpCommand;
  const config = mcpConfig(command, t("use.connect.mcp.placeholder"));
  const [before, after] = t("use.connect.mcp.cursor", { file: "\u0000" }).split("\u0000");
  return (
    <Card className="flex flex-col gap-6">
      <p>{t("use.connect.mcp.body")}</p>
      <ol className="flex list-decimal flex-col gap-5 pl-6 marker:font-semibold">
        <li className="pl-1">
          <p>{t("use.connect.mcp.step1")}</p>
          <ul className="mt-1 text-muted">
            <li>{t("use.connect.mcp.claude")}</li>
            <li>
              {before}
              <Mono className="text-fg">.cursor\mcp.json</Mono>
              {after}
            </li>
          </ul>
        </li>
        <li className="pl-1">
          <p>{t("use.connect.mcp.step2")}</p>
          <div className="mt-3 flex flex-col gap-3">
            <CodeBlock wrap={false} label={t("use.connect.mcp.config")}>{config}</CodeBlock>
            <div>
              <CopyButton text={config} label={t("use.connect.mcp.copy")} />
            </div>
            {!command && <Callout tone="warn">{t("use.connect.mcp.placeholderNote")}</Callout>}
          </div>
        </li>
        <li className="pl-1">{t("use.connect.mcp.step3")}</li>
      </ol>
      <Disclosure title={t("use.connect.mcp.http")}>
        <dl>
          <CopyRow label={t("use.connect.api.url")} value={mcpUrl(API_BASE)} copyLabel={t("use.connect.mcp.copyHttp")} />
        </dl>
      </Disclosure>
      <div>
        <h3 className="mb-2 font-semibold">{t("use.connect.mcp.tools")}</h3>
        <ul className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
          {MCP_TOOLS.map((tool) => (
            <li key={tool}>
              {t(`use.connect.mcp.tool.${tool}`)} <Mono className="block text-sm text-muted">{tool}</Mono>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

export default function ConnectPage() {
  const t = useT();
  const { isEnabled } = useModules();
  return (
    <UseFrame>
      <div className="max-w-prose">
        <p>{t("use.connect.intro")}</p>
        <ul className="mt-2 list-disc pl-6">
          <li>{t("use.connect.choiceApi")}</li>
          <li>{t("use.connect.choiceMcp")}</li>
        </ul>
        <p className="mt-3 text-muted">{t("use.connect.localOnly")}</p>
      </div>
      <Section title={t("use.connect.api.title")}>
        <Api />
      </Section>
      <Section title={t("use.connect.mcp.title")} actions={<Term k="mcp">{t("common.learnMore")}</Term>}>
        {isEnabled("mcp") ? <Mcp /> : <ModuleOff id="mcp" />}
      </Section>
    </UseFrame>
  );
}
