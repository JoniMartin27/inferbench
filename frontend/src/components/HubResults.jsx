// Resultados de buscar en Hugging Face. Los usan la página «Todo Hugging Face» y el selector.
import { Globe, SearchX } from "lucide-react";
import { useI18n } from "../i18n/index.jsx";
import { formatCompact, formatGb, formatMonth, formatParams } from "../lib/format.js";
import { hubRows } from "../lib/hub.js";
import { Button, Callout, EmptyState, QueryState, cx } from "../ui/index.js";

export function useHubMeta() {
  const { t, lang } = useI18n();
  return (row) => [
    t("hub.by", { author: row.author }),
    row.params_b == null ? t("hub.unknownSize") : formatParams(row.params_b, lang),
    row.size_gb != null && t("picker.needs", { size: formatGb(row.size_gb, lang) }),
    row.vision && t("domain.use.vision"),
    row.created && formatMonth(row.created, lang),
    t("hub.downloads", { n: formatCompact(row.downloads, lang) }),
    row.gated && t("hub.gated"),
  ];
}

// children(rows): cómo se pinta la lista. query: lo que devuelve useHubSearch.
// className: para los elementos sueltos, cuando la lista llega hasta los bordes.
export function HubResults({ query, className, children }) {
  const { t } = useI18n();
  const pages = query.data?.pages;
  return (
    <QueryState query={query} loadingLabel={t("hub.loading")}>
      {() => {
        const rows = hubRows(pages);
        return (
          <>
            <p role="status" className="sr-only">
              {t("hub.shown", { n: rows.length })}
            </p>
            {rows.length > 0 ? (
              children(rows)
            ) : (
              <div className={className}>
                <EmptyState icon={query.hasNextPage ? Globe : SearchX} title={t("hub.empty")}>
                  {t(query.hasNextPage ? "hub.emptyPage" : "hub.emptyHint")}
                </EmptyState>
              </div>
            )}
            {query.isFetchNextPageError && <Callout tone="bad" live className={className} title={t("common.loadError")} />}
            {query.hasNextPage && (
              <Button className={cx("self-start", className)} loading={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
                {t("hub.more")}
              </Button>
            )}
          </>
        );
      }}
    </QueryState>
  );
}
