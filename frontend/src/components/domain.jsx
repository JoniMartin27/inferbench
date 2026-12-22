// Cómo se enseña cada concepto del dominio. Se usan siempre estos componentes, no el dato
// crudo: así «¿funciona en mi equipo?» se ve y se llama igual en toda la app.
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  CircleSlash,
  Cloud,
  Loader2,
  MinusCircle,
  XCircle,
} from "lucide-react";
import { useI18n, useT } from "../i18n/index.jsx";
import {
  DAMAGE_TONE,
  PROMPTS,
  RECOMMENDED_QUANT,
  RUN_STATUS_TONE,
  VERDICTS,
  damageLevel,
  modelUses,
  quantLevel,
  runStatusOf,
  scoreTone,
  verdictOf,
} from "../lib/domain.js";
import { NO_DATA, formatNumber } from "../lib/format.js";
import { useEngines, useModels } from "../state/queries.js";
import { Badge, Meta, Mono, cx } from "../ui/index.js";

const VERDICT_ICONS = {
  ok: CheckCircle2,
  moe: CheckCircle2,
  partial: AlertTriangle,
  cpu: AlertTriangle,
  disk: XCircle,
  fail: XCircle,
  nofile: CircleSlash,
  api: Cloud,
  unknown: CircleDashed,
};

// ¿Funciona este modelo aquí? `status` es el de compat / quants / optimize.
// explain: añade debajo la frase que dice por qué.
export function Verdict({ status, explain = false }) {
  const t = useT();
  const key = verdictOf(status);
  const badge = (
    <Badge tone={VERDICTS[key]?.tone ?? "neutral"} icon={VERDICT_ICONS[key]}>
      {t(`domain.verdict.label.${key}`)}
    </Badge>
  );
  if (!explain) return badge;
  return (
    <div>
      {badge}
      <p className="mt-2 max-w-prose text-muted">{t(`domain.verdict.desc.${key}`)}</p>
    </div>
  );
}

// «Q4_K_M · Equilibrada (recomendada)». Primero el nombre técnico, que es el que se busca.
export function QuantName({ quant, showRecommended = false }) {
  const t = useT();
  if (!quant || quant === "none") return <span className="text-muted">{NO_DATA}</span>;
  return (
    <Meta>
      <Mono className="text-fg">{quant}</Mono>
      <>
        {t(`domain.quant.${quantLevel(quant)}`)}
        {showRecommended && quant === RECOMMENDED_QUANT && ` (${t("domain.quant.recommended")})`}
      </>
    </Meta>
  );
}

const RUN_ICONS = {
  running: Loader2,
  done: CheckCircle2,
  error: XCircle,
  cancelled: MinusCircle,
  interrupted: AlertTriangle,
  unknown: CircleDashed,
};

export function RunStatus({ status }) {
  const t = useT();
  const key = runStatusOf(status);
  return (
    <Badge tone={RUN_STATUS_TONE[key] ?? "neutral"} icon={RUN_ICONS[key]}>
      {t(`domain.runStatus.${key}`)}
    </Badge>
  );
}

const TONE_TEXT = { ok: "text-ok", warn: "text-warn", bad: "text-bad", neutral: "text-muted" };
const TONE_BAR = { ok: "bg-ok", warn: "bg-warn", bad: "bg-bad", neutral: "bg-control" };

// Nota de 0 a 100. La cifra manda; la barra y el color solo ayudan a comparar de un vistazo.
export function Score({ value, bar = true }) {
  const { lang } = useI18n();
  if (value == null) return <span className="text-muted">{NO_DATA}</span>;
  const tone = scoreTone(value);
  return (
    <span className="inline-flex items-center gap-2 tabular">
      {bar && (
        <span aria-hidden className="h-1.5 w-12 overflow-hidden rounded-full bg-surface-2">
          <span className={cx("block h-full rounded-full", TONE_BAR[tone])} style={{ width: `${value}%` }} />
        </span>
      )}
      <span>
        <span className={cx("font-semibold", TONE_TEXT[tone])}>{formatNumber(value, lang)}</span>
        <span className="text-muted">/100</span>
      </span>
    </span>
  );
}

// Cuánto se nota la compresión. `sameTop`: % de palabras iguales a las de la referencia.
export function Damage({ sameTop }) {
  const t = useT();
  const level = damageLevel(sameTop);
  return <Badge tone={DAMAGE_TONE[level]}>{t(`domain.damage.${level}`)}</Badge>;
}

export function ModelUses({ model, className }) {
  const t = useT();
  return (
    <span className={className}>
      {modelUses(model)
        .map((use) => t(`domain.use.${use}`))
        .join(", ")}
    </span>
  );
}

export function PromptName({ id }) {
  const t = useT();
  // Una prueba antigua puede llevar preguntas que ya no existen.
  return PROMPTS.some((p) => p.id === id) ? t(`domain.prompt.name.${id}`) : <Mono>{id}</Mono>;
}

export function Difficulty({ level }) {
  const t = useT();
  return <span className="text-sm text-muted">{t(`domain.prompt.difficulty.${level}`)}</span>;
}

// (id) => nombre que se enseña; si no se conoce, el propio id.
export function useModelName() {
  const { data } = useModels();
  return (id) => data?.find((m) => m.id === id)?.name ?? id ?? NO_DATA;
}

export function useEngineName() {
  const { data } = useEngines();
  return (id) => data?.find((e) => e.meta.id === id)?.meta.name ?? id ?? NO_DATA;
}
