// Decisión 3: qué preguntas se le hacen.
import { ShieldCheck } from "lucide-react";
import { useT } from "../../i18n/index.jsx";
import { Difficulty } from "../../components/domain.jsx";
import { canSee } from "../../lib/benchmarkConfig.js";
import { DEFAULT_PROMPTS, EXPERT_PROMPTS, PROMPTS, PROMPT_GROUPS, sortPrompts } from "../../lib/domain.js";
import { Button, Card, Checkbox, FieldGroup, Section } from "../../ui/index.js";

const same = (a, b) => a.length === b.length && a.every((id) => b.includes(id));

export function QuestionsStep({ measure }) {
  const t = useT();
  const { patch, resolved, model, form } = measure;
  // Sin modelo aún no se sabe: se deja elegir y, si no ve imágenes, se apartan al elegirlo.
  const sees = canSee(resolved, model) || (!model && !resolved.local && !form.customModel);
  const chosen = sees ? form.prompts : resolved.prompts;
  const available = PROMPTS.filter((p) => sees || !p.vision).map((p) => p.id);
  const exam = EXPERT_PROMPTS.filter((id) => available.includes(id));
  const set = (prompts) => patch({ prompts: sortPrompts(prompts) });
  const toggle = (id, on) => set(on ? [...form.prompts, id] : form.prompts.filter((p) => p !== id));
  const runsCode = PROMPTS.some((p) => p.runsCode && chosen.includes(p.id));

  return (
    <Section title={t("measure.questions.title")} description={t("measure.questions.lead")}>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" aria-pressed={same(chosen, DEFAULT_PROMPTS)} onClick={() => set(DEFAULT_PROMPTS)}>
          {t("measure.questions.recommended", { n: DEFAULT_PROMPTS.length })}
        </Button>
        <Button size="sm" aria-pressed={same(chosen, exam)} onClick={() => set(exam)}>
          {t("measure.questions.exam", { n: exam.length })}
        </Button>
        <Button size="sm" aria-pressed={same(chosen, available)} onClick={() => set(available)}>
          {t("measure.questions.all", { n: available.length })}
        </Button>
        <span className="ml-2 text-muted" role="status">
          {t("measure.questions.count", { n: chosen.length })}
        </span>
      </div>
      <p className="max-w-prose text-sm text-muted">{t("measure.questions.examHelp")}</p>
      <Card className="flex flex-col divide-y divide-line !py-0">
        {PROMPT_GROUPS.map((group) => (
          // El <legend> se pinta sobre el borde de su fieldset: la línea la lleva este div.
          <div key={group} className="py-5">
            <FieldGroup
              label={t(`domain.prompt.group.${group}`)}
              help={group === "vision" && !sees ? t("measure.questions.noVision") : undefined}
            >
              <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
                {PROMPTS.filter((p) => p.group === group).map((p) => (
                  <Checkbox
                    key={p.id}
                    checked={chosen.includes(p.id)}
                    onChange={(on) => toggle(p.id, on)}
                    label={t(`domain.prompt.name.${p.id}`)}
                    help={t(`domain.prompt.desc.${p.id}`)}
                    meta={<Difficulty level={p.difficulty} />}
                    disabled={p.vision && !sees}
                  />
                ))}
              </div>
            </FieldGroup>
          </div>
        ))}
      </Card>
      {runsCode && (
        <p className="flex max-w-prose items-start gap-2 text-sm text-muted">
          <ShieldCheck size={17} className="mt-0.5 shrink-0" aria-hidden />
          {t("measure.questions.runsCode")}
        </p>
      )}
    </Section>
  );
}
