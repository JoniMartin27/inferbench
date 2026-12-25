// Diálogo para elegir modelo. El mismo en Medir y en Usar.
import { useMemo, useState } from "react";
import { FolderSearch, SearchX } from "lucide-react";
import { useI18n } from "../i18n/index.jsx";
import { isImageModel, isUsableStatus, modelAvailableOn, verdictRank } from "../lib/domain.js";
import { formatGb, formatParams } from "../lib/format.js";
import { localKind } from "../lib/modelGuide.js";
import { isHubId, repoInQuery } from "../lib/hub.js";
import { useCatalog } from "../state/catalog.js";
import { openHubModel, useHubSearch } from "../state/hub.js";
import { useLocalModels, useRecommendations } from "../state/queries.js";
import { Button, Dialog, EmptyState, ErrorState, Loading, Meta, QueryState, SearchInput, Segmented } from "../ui/index.js";
import { ModelUses, QuantName, Verdict } from "./domain.jsx";
import { HubResults, useHubMeta } from "./HubResults.jsx";

const matches = (query, ...fields) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = fields.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => text.includes(w));
};

function Row({ title, meta, aside, onClick }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="flex w-full items-center justify-between gap-4 px-6 py-3 text-left hover:bg-surface-2 focus-visible:-outline-offset-2"
      >
        <span className="min-w-0">
          <span className="block break-words font-semibold">{title}</span>
          <Meta className="text-sm">{meta}</Meta>
        </span>
        {aside}
      </button>
    </li>
  );
}

function Group({ title, children }) {
  return (
    <section aria-label={title}>
      <h3 className="px-6 pb-1 pt-4 text-sm font-semibold text-muted">{title}</h3>
      <ul>{children}</ul>
    </section>
  );
}

// Lo que cambia al escribir, para quien no ve la lista.
function PickerCount({ n }) {
  const { t } = useI18n();
  return (
    <p role="status" className="sr-only">
      {t("picker.count", { n })}
    </p>
  );
}

function CatalogList({ engine, kind, query, onPick }) {
  const { t, lang } = useI18n();
  const compat = useCatalog({ engine });
  const { data: recommended, isPending: ranking } = useRecommendations();
  const [showAll, setShowAll] = useState(false);

  const { rows, hidden } = useMemo(() => {
    const all = (compat.data ?? []).filter(
      ({ model }) =>
        (kind === "all" || isImageModel(model) === (kind === "image")) &&
        // Los de imagen llevan su propio motor.
        (isImageModel(model) || modelAvailableOn(model, engine)) &&
        matches(query, model.name, model.id, model.family, model.tags.join(" ")),
    );
    const runs = (r) => isImageModel(r.model) || isUsableStatus(r.status);
    const visible = showAll ? all : all.filter(runs);
    visible.sort(
      (a, b) => verdictRank(a.status) - verdictRank(b.status) || b.model.params_b - a.model.params_b,
    );
    return { rows: visible, hidden: all.length - visible.length };
  }, [compat.data, engine, kind, query, showAll]);

  const byId = new Map(rows.map((r) => [r.model.id, r]));
  const top =
    query || kind === "image"
      ? []
      : (recommended ?? []).map((r) => byId.get(r.model.id)).filter((r) => r?.status === "ok").slice(0, 5);

  const row = ({ model, status, totalGb: total }) => (
    <Row
      key={model.id}
      title={model.name}
      meta={
        [
          formatParams(model.params_b, lang),
          !isImageModel(model) && t("picker.needs", { size: formatGb(total, lang) }),
          <ModelUses key="uses" model={model} />,
        ]
      }
      aside={!isImageModel(model) && <Verdict status={status} />}
      onClick={() => onPick({ model: model.id })}
    />
  );

  // Se espera a tener las dos cosas: si no, los recomendados aparecen después y empujan la lista.
  if (ranking) return <Loading className="px-6" />;
  return (
    <QueryState query={compat}>
      {() => (
        <>
          <PickerCount n={rows.length} />
          {top.length > 0 && <Group title={t("picker.recommended")}>{top.map(row)}</Group>}
          {rows.length > 0 && <Group title={query ? t("picker.matches") : t("picker.all")}>{rows.map(row)}</Group>}
          {rows.length === 0 && (
            <div className="p-6">
              <EmptyState icon={SearchX} title={t("picker.empty")}>
                {t("picker.emptyHint")}
              </EmptyState>
            </div>
          )}
          {hidden > 0 && (
            <div className="px-6 py-4">
              <Button size="sm" variant="ghost" onClick={() => setShowAll(true)}>
                {t("picker.showHidden", { n: hidden })}
              </Button>
            </div>
          )}
        </>
      )}
    </QueryState>
  );
}

function LocalList({ query, onPick }) {
  const { t, lang } = useI18n();
  const local = useLocalModels();
  return (
    <QueryState query={local} loadingLabel={t("picker.scanning")}>
      {(files) => {
        const rows = files.filter(
          (f) => localKind(f) === "model" && matches(query, f.filename, f.name, f.architecture),
        );
        return (
          <>
            <PickerCount n={rows.length} />
            {!rows.length && (
              <div className="p-6">
                <EmptyState
                  icon={FolderSearch}
                  title={query ? t("picker.empty") : t("picker.noLocal")}
                  action={!query && <Button to="/settings/folders">{t("picker.addFolder")}</Button>}
                >
                  {query ? t("picker.emptyHint") : t("picker.noLocalHint")}
                </EmptyState>
              </div>
            )}
            <ul className={rows.length ? "py-2" : "hidden"}>
              {rows.map((file) => (
                <Row
                  key={file.path}
                  title={file.filename}
                  meta={
                    [formatGb(file.size_gb, lang), formatParams(file.params_b, lang), file.mmproj && t("domain.use.vision")]
                  }
                  aside={
                    <span className="hidden shrink-0 text-sm sm:block">
                      <QuantName quant={file.quant} />
                    </span>
                  }
                  onClick={() => onPick({ local: file })}
                />
              ))}
            </ul>
          </>
        );
      }}
    </QueryState>
  );
}

// Todo Hugging Face. Al elegir uno se leen sus datos, y desde ahí es como los del catálogo.
function HubList({ query, onPick }) {
  const { t } = useI18n();
  const search = useHubSearch({ query });
  const meta = useHubMeta();
  const [opening, setOpening] = useState(null);
  const [error, setError] = useState(null);
  const pasted = repoInQuery(query);
  const open = async (repo, id) => {
    setError(null);
    setOpening(repo);
    try {
      // Los que ya están en el catálogo se abren sin leer nada.
      onPick({ model: id && !isHubId(id) ? id : (await openHubModel(repo)).id });
    } catch (e) {
      setError(e);
    } finally {
      setOpening(null);
    }
  };
  if (opening) return <Loading className="px-6" label={t("hub.opening", { name: opening })} />;
  return (
    <>
      <p className="px-6 pt-4 text-sm text-muted">{t("hub.privacy")}</p>
      {error && (
        <div className="px-6 pt-4">
          <ErrorState error={error} title={t("hub.openError")} />
        </div>
      )}
      {pasted && (
        <div className="px-6 pt-4">
          <Button variant="primary" onClick={() => open(pasted)}>
            {pasted}
          </Button>
        </div>
      )}
      <div className="flex flex-col gap-4 pb-6">
        <HubResults query={search} className="mx-6">
          {(rows) => (
            <Group title={t("hub.results")}>
              {rows.map((row) => (
                <Row
                  key={row.repo}
                  title={row.name}
                  meta={meta(row)}
                  aside={row.status && <Verdict status={row.status} />}
                  onClick={() => open(row.repo, row.id)}
                />
              ))}
            </Group>
          )}
        </HubResults>
      </div>
    </>
  );
}

/*
  onPick recibe { model: id del catálogo } o { local: fichero de /api/models/local }.
  allowLocal: ofrece también los ficheros del equipo (solo tiene sentido con llama.cpp, y no
  en Usar: el servidor solo carga modelos con ficha).
  allowHub: ofrece también todo Hugging Face (solo publica para llama.cpp).
  kind: "text" | "image" | "all".
*/
export function ModelPicker({ open, onOpenChange, onPick, engine = "llamacpp", kind = "text", allowLocal = false, allowHub = false }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("catalog");
  const sources = [
    { value: "catalog", label: t("picker.catalog") },
    allowHub && { value: "hub", label: t("hub.tab") },
    allowLocal && { value: "local", label: t("picker.local") },
  ].filter(Boolean);
  // Al cambiar de motor puede desaparecer la que estaba elegida.
  const source = sources.some((s) => s.value === picked) ? picked : "catalog";
  const pick = (choice) => {
    onPick(choice);
    onOpenChange(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setQuery("");
        onOpenChange(next);
      }}
      title={t("picker.title")}
      size="lg"
      flush
    >
      <div className="sticky top-0 z-10 flex flex-wrap gap-3 border-b border-line bg-surface px-6 pb-4 pt-1">
        <SearchInput
          autoFocus
          className="min-w-60 flex-1"
          value={query}
          onChange={setQuery}
          label={t("picker.search")}
          placeholder={t("picker.placeholder")}
        />
        {sources.length > 1 && (
          <Segmented
            label={t("picker.source")}
            value={source}
            onChange={setPicked}
            options={sources}
          />
        )}
      </div>
      {/* Alto fijo: el diálogo no salta al filtrar. */}
      <div className="h-[55vh] overflow-y-auto">
        {source === "local" && <LocalList query={query} onPick={pick} />}
        {source === "hub" && <HubList query={query} onPick={pick} />}
        {source === "catalog" && <CatalogList engine={engine} kind={kind} query={query} onPick={pick} />}
      </div>
    </Dialog>
  );
}
