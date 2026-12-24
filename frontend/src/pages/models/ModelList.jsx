// Lista de modelos: cada fila es un enlace a su ficha.
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { ChevronRight } from "lucide-react";
import { ModelUses, Verdict } from "../../components/domain.jsx";
import { useI18n, useT } from "../../i18n/index.jsx";
import { groupByVerdict } from "../../lib/catalog.js";
import { modelUses, verdictOf } from "../../lib/domain.js";
import { formatGb, formatParams } from "../../lib/format.js";
import { Button, Card, Meta } from "../../ui/index.js";

const PAGE = 12;

/*
  El enlace es el nombre, pero ocupa toda la fila: se puede pulsar en cualquier sitio, abrir con
  el teclado y copiar. `from` permite que «volver» conserve los filtros.
  meta: datos bajo el nombre. note: línea aparte. needs y status: a la derecha.
*/
export function ModelRow({ model, meta, note, needs, status, linkRef }) {
  const { t } = useI18n();
  const { pathname, search } = useLocation();
  return (
    <li className="relative flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line px-5 py-3.5 last:border-0 hover:bg-surface-2">
      <div className="min-w-0 flex-1 basis-60">
        <Link
          ref={linkRef}
          to={`/models/m/${encodeURIComponent(model.id)}`}
          state={{ from: pathname + search }}
          className="break-words font-semibold after:absolute after:inset-0"
        >
          {model.name}
        </Link>
        <div>
          <Meta className="text-sm">{meta}</Meta>
        </div>
        {note && <div className="mt-1 text-sm">{note}</div>}
      </div>
      <div className="flex items-center gap-4">
        {needs != null && <span className="w-36 text-sm text-muted tabular sm:text-right">{t("models.list.needs", { size: needs })}</span>}
        {status && (
          <span className="w-36">
            <Verdict status={status} />
          </span>
        )}
        <ChevronRight size={18} className="hidden shrink-0 text-muted sm:block" aria-hidden />
      </div>
    </li>
  );
}

export function CatalogRow({ row, linkRef }) {
  const { t, lang } = useI18n();
  const { model } = row;
  return (
    <ModelRow
      linkRef={linkRef}
      model={model}
      meta={[
        formatParams(model.params_b, lang),
        modelUses(model).length > 0 && <ModelUses key="uses" model={model} />,
        model.tags.includes("popular") && t("models.list.popular"),
      ]}
      needs={row.totalGb == null ? null : formatGb(row.totalGb, lang)}
      status={row.status}
    />
  );
}

// Lista con un tope: 200 filas seguidas esconden que hay más grupos debajo.
function CappedList({ rows, label }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const firstNew = useRef(null);
  useEffect(() => {
    if (open) firstNew.current?.focus();
  }, [open]);
  const shown = open ? rows : rows.slice(0, PAGE);
  const rest = rows.length - shown.length;
  return (
    <>
      <Card as="ul" padded={false} aria-label={label} className="overflow-hidden">
        {shown.map((row, i) => (
          <CatalogRow key={row.model.id} row={row} linkRef={i === PAGE ? firstNew : undefined} />
        ))}
      </Card>
      {rest > 0 && (
        <Button className="self-start" onClick={() => setOpen(true)}>
          {t("models.list.more", { n: rest })}
        </Button>
      )}
    </>
  );
}

function VerdictGroup({ status, rows }) {
  const t = useT();
  const key = verdictOf(status);
  return (
    <div className="flex flex-col gap-3">
      <div className="max-w-prose">
        <h3 className="font-semibold">
          {t(`domain.verdict.label.${key}`)} <span className="font-normal text-muted">({rows.length})</span>
        </h3>
        <p className="text-sm text-muted">{t(`domain.verdict.desc.${key}`)}</p>
      </div>
      <CappedList rows={rows} label={t(`domain.verdict.label.${key}`)} />
    </div>
  );
}

// grouped: por veredicto, con lo que significa cada uno.
export function ModelList({ rows, grouped, label }) {
  if (!grouped) return <CappedList rows={rows} label={label} />;
  return (
    <div className="flex flex-col gap-8">
      {groupByVerdict(rows).map((g) => (
        <VerdictGroup key={g.status} {...g} />
      ))}
    </div>
  );
}
