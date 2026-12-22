// Modelos que ya están en el disco, descargados por InferBench o por otras apps.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FolderSearch, RefreshCw, SearchX } from "lucide-react";
import { api } from "../../api/client.js";
import { QuantName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { quantBits } from "../../lib/domain.js";
import { formatGb, formatNumber, formatParams } from "../../lib/format.js";
import { catalogMatch, localKind, matchesFile, measureLink, totalSize } from "../../lib/modelGuide.js";
import { keys, useLocalModels, useModels } from "../../state/queries.js";
import {
  Button,
  Callout,
  CopyButton,
  DataTable,
  Disclosure,
  EmptyState,
  Meta,
  Mono,
  QueryState,
  SearchInput,
  Section,
  Term,
  TextLink,
  useToast,
} from "../../ui/index.js";
import { ModelsFrame } from "./ModelsFrame.jsx";
import { useNarrow } from "./useNarrow.js";

// Lo que distingue una carpeta de otra es el final; la ruta entera va en «Copiar ruta».
const shortFolder = (dir) => {
  const parts = String(dir ?? "").split(/[\\/]/).filter(Boolean);
  return parts.length > 2 ? `…\\${parts.slice(-2).join("\\")}` : dir;
};

function FilesTable({ files, models }) {
  const { t, lang } = useI18n();
  const narrow = useNarrow();
  return (
    <DataTable
      caption={t("models.local.table")}
      rows={files}
      rowKey={(f) => f.path}
      initialSort={{ key: "size", desc: true }}
      columns={[
        {
          key: "name",
          header: t("models.local.name"),
          rowHeader: true,
          className: narrow ? "min-w-48" : "min-w-64",
          sort: (f) => f.filename.toLowerCase(),
          render: (f) => {
            const known = catalogMatch(f, models);
            return (
              <>
                <span className="block break-words font-semibold">
                  {known ? <TextLink to={`/models/m/${encodeURIComponent(known.id)}`}>{f.filename}</TextLink> : f.filename}
                </span>
                <span className="block break-words text-sm text-muted" title={f.dir}>
                  {shortFolder(f.dir)}
                </span>
                {f.architecture && (
                  <Meta className="text-sm">
                    {t("models.local.arch", { name: f.architecture })}
                    {f.n_layer && t("models.local.layers", { n: f.n_layer })}
                    {f.is_moe && "MoE"}
                  </Meta>
                )}
                {narrow && (
                  <Meta className="text-sm">
                    <QuantName quant={f.quant} />
                    {formatParams(f.params_b, lang)}
                  </Meta>
                )}
                {f.mmproj && <span className="block text-sm">{t("domain.use.vision")}</span>}
              </>
            );
          },
        },
        {
          key: "size",
          header: t("models.local.size"),
          align: "right",
          className: "whitespace-nowrap",
          sort: (f) => f.size_gb,
          descFirst: true,
          render: (f) => formatGb(f.size_gb, lang),
        },
        !narrow && {
          key: "quant",
          header: t("models.versions.version"),
          term: "quant",
          className: "min-w-56",
          sort: (f) => quantBits(f.quant),
          descFirst: true,
          render: (f) => <QuantName quant={f.quant} />,
        },
        !narrow && {
          key: "params",
          header: t("models.local.params"),
          term: "params",
          align: "right",
          sort: (f) => f.params_b,
          descFirst: true,
          render: (f) => formatParams(f.params_b, lang),
        },
        !narrow && {
          key: "context",
          header: t("models.local.context"),
          term: "context",
          align: "right",
          sort: (f) => f.context_length,
          descFirst: true,
          render: (f) => formatNumber(f.context_length, lang),
        },
        {
          key: "actions",
          header: <span className="sr-only">{t("models.versions.action")}</span>,
          render: (f) => (
            <span className="flex items-center justify-end gap-1">
              <Button size="sm" to={measureLink({ local: f.path })}>
                {t("models.versions.measure")}
                <span className="sr-only"> {f.filename}</span>
              </Button>
              <CopyButton iconOnly text={f.path} label={t("models.local.copyPath", { file: f.filename })} />
            </span>
          ),
        },
      ].filter(Boolean)}
    />
  );
}

// Lo que hay en el disco y no es un modelo con el que conversar: qué es y por qué no lleva acción.
function OtherFiles({ files }) {
  const { t, lang } = useI18n();
  if (!files.length) return null;
  return (
    <Disclosure
      title={t("models.local.others", { n: files.length })}
      summary={formatGb(totalSize(files), lang)}
    >
      <ul className="flex flex-col gap-4">
        {files.map((f) => (
          <li key={f.path} className="max-w-prose">
            <div className="flex items-start justify-between gap-4">
              <p className="min-w-0 break-words font-semibold">
                {f.filename} <span className="font-normal text-muted">({formatGb(f.size_gb, lang)})</span>
              </p>
              <CopyButton iconOnly text={f.path} label={t("models.local.copyPath", { file: f.filename })} />
            </div>
            <p className="text-sm text-muted">{t(`models.local.kind.${localKind(f)}`)}</p>
            {f.error && <Mono className="block break-words text-sm text-muted">{f.error}</Mono>}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

function Files({ files }) {
  const { t, lang } = useI18n();
  const { data: models } = useModels();
  const [query, setQuery] = useState("");
  const usable = files.filter((f) => localKind(f) === "model");
  const found = usable.filter((f) => matchesFile(f, query));
  return (
    <>
      <Section
        title={t("models.local.title")}
        description={t("models.local.summary", { n: usable.length, size: formatGb(totalSize(files), lang) })}
      >
        <SearchInput
          className="max-w-xl"
          value={query}
          onChange={setQuery}
          label={t("models.local.search")}
          placeholder={t("models.local.placeholder")}
        />
        <p role="status" className="sr-only">
          {query ? t("models.list.count", { n: found.length }) : ""}
        </p>
        {found.length > 0 ? (
          <FilesTable files={found} models={models} />
        ) : (
          <EmptyState
            icon={SearchX}
            title={t(query ? "picker.empty" : "models.local.onlyOthersTitle")}
            action={query && <Button onClick={() => setQuery("")}>{t("models.list.clear")}</Button>}
          >
            {t(query ? "models.local.emptyHint" : "models.local.onlyOthers")}
          </EmptyState>
        )}
        <OtherFiles files={files.filter((f) => localKind(f) !== "model")} />
      </Section>
      <Section title={t("models.local.spaceTitle")}>
        <p className="max-w-prose">{t("models.local.space")}</p>
        <p className="max-w-prose text-muted">
          {t("models.local.use")} <Term k="gguf" />
        </p>
      </Section>
    </>
  );
}

export default function LocalPage() {
  const { t } = useI18n();
  const toast = useToast();
  const client = useQueryClient();
  const local = useLocalModels();
  // Relee la cabecera de todos los ficheros: varios segundos.
  const rescan = useMutation({
    mutationFn: () => api.localModels(true),
    onSuccess: (files) => {
      client.setQueryData(keys.localModels, files);
      toast.ok(t("models.local.rescanned", { n: files.filter((f) => localKind(f) === "model").length }));
    },
    onError: (e) => toast.error(e),
  });
  return (
    <ModelsFrame
      actions={
        <>
          <Button icon={RefreshCw} loading={rescan.isPending} onClick={() => rescan.mutate()}>
            {t("models.local.rescan")}
          </Button>
          <Button to="/settings/folders">{t("models.local.folders")}</Button>
        </>
      }
    >
      {rescan.isPending && <Callout live>{t("models.local.rescanning")}</Callout>}
      <QueryState
        query={local}
        loadingLabel={t("models.local.loading")}
        empty={(files) =>
          !files.length && (
            <EmptyState
              icon={FolderSearch}
              title={t("picker.noLocal")}
              action={
                <>
                  <Button variant="primary" to="/models">
                    {t("models.page.explore")}
                  </Button>
                  <Button to="/settings/folders">{t("picker.addFolder")}</Button>
                </>
              }
            >
              {t("picker.noLocalHint")}
            </EmptyState>
          )
        }
      >
        {(files) => <Files files={files} />}
      </QueryState>
    </ModelsFrame>
  );
}
