import { useEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { SearchX } from "lucide-react";
import { useI18n } from "../../i18n/index.jsx";
import { DICTS } from "../../i18n/dicts.js";
import { searchGlossary } from "../../lib/glossaryGroups.js";
import { Disclosure, EmptyState, SearchInput, Section } from "../../ui/index.js";

export function Glossary() {
  const { t, lang } = useI18n();
  const [params] = useSearchParams();
  const { key } = useLocation();
  const term = params.get("term");
  const entries = DICTS[lang].glossary;
  const known = term && Object.hasOwn(entries, term) ? term : null;
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState({});
  const list = useRef(null);
  const groups = searchGlossary(entries, query);

  // Llegar con ?term= abre esa palabra y lleva allí el foco. Se espera un instante porque la
  // página pone antes el foco en su título.
  useEffect(() => {
    if (!known) return undefined;
    setQuery("");
    setOpen((o) => ({ ...o, [known]: true }));
    const id = setTimeout(() => {
      const trigger = list.current?.querySelector(`[data-term="${known}"] button`);
      trigger?.scrollIntoView({ block: "center" });
      trigger?.focus({ preventScroll: true });
    }, 50);
    return () => clearTimeout(id);
  }, [known, key]);

  return (
    <Section title={t("help.glossary.title")}>
      <SearchInput
        className="max-w-md"
        value={query}
        onChange={setQuery}
        label={t("help.glossary.search")}
      />
      <div ref={list} className="flex flex-col gap-6">
        {groups.map((group) => (
          <div key={group.id}>
            <h3 className="mb-1 text-sm font-semibold text-muted">{t(`help.glossary.group.${group.id}`)}</h3>
            {group.keys.map((k) => (
              <div key={k} data-term={k}>
                <Disclosure
                  title={entries[k].name}
                  open={!!open[k]}
                  onOpenChange={(value) => setOpen((o) => ({ ...o, [k]: value }))}
                >
                  <p className="max-w-prose">{entries[k].short}</p>
                  <p className="mt-2 max-w-prose text-muted">{entries[k].more}</p>
                </Disclosure>
              </div>
            ))}
          </div>
        ))}
        {!groups.length && (
          <EmptyState icon={SearchX} title={t("help.glossary.empty")}>
            {t("help.glossary.emptyHint")}
          </EmptyState>
        )}
      </div>
    </Section>
  );
}
