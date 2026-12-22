// Solo mientras quede algo por hacer. Se marca con lo que de verdad hay en el equipo.
import { useState } from "react";
import { CheckCircle2, Circle } from "lucide-react";
import { useI18n } from "../../i18n/index.jsx";
import { firstSteps } from "../../lib/home.js";
import { useModules } from "../../state/modules.jsx";
import { useHistory, useLocalModels } from "../../state/queries.js";
import { USED_KEY, useServe } from "../../state/serve.js";
import { Button, Card, Section, useToast } from "../../ui/index.js";

const HIDDEN = "inferbench:hideFirstSteps";

const flag = (key) => {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};
const setFlag = (key) => {
  try {
    localStorage.setItem(key, "1");
  } catch {
    /* vale para esta sesión */
  }
};

export function FirstSteps() {
  const { t } = useI18n();
  const toast = useToast();
  const { isEnabled, ready } = useModules();
  const history = useHistory();
  const local = useLocalModels();
  const serve = useServe();
  const [hidden, setHidden] = useState(() => flag(HIDDEN));

  const served = !!serve.status?.served;
  const historyOn = isEnabled("history");
  // Sin los datos no se enseña: aparecerían pasos «pendientes» que ya están hechos.
  if (hidden || !ready || local.isPending || (historyOn && !history.data)) return null;

  const steps = firstSteps({
    runs: historyOn ? history.data : [],
    localCount: local.data?.length ?? 0,
    served,
    usedBefore: flag(USED_KEY),
    enabled: {
      benchmark: isEnabled("benchmark"),
      history: historyOn,
      serve: isEnabled("serve"),
    },
  });
  if (!steps.length) return null;
  const next = steps.find((s) => !s.done);

  return (
    <Section
      title={t("home.steps.title")}
      description={t("home.steps.progress", { done: steps.filter((s) => s.done).length, total: steps.length })}
      actions={
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setFlag(HIDDEN);
            setHidden(true);
            toast.info(t("home.steps.hidden"));
          }}
        >
          {t("home.steps.hide")}
        </Button>
      }
    >
      <Card as="ol" padded={false} className="divide-y divide-line">
        {steps.map((step) => {
          const Icon = step.done ? CheckCircle2 : Circle;
          return (
            <li key={step.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
              <Icon size={20} className={step.done ? "text-ok" : "text-muted"} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">
                  {t(`home.steps.${step.id}.label`)}
                  <span className="ml-2 text-sm font-normal text-muted">
                    ({t(step.done ? "home.steps.done" : "home.steps.pending")})
                  </span>
                </p>
                {!step.done && <p className="text-sm text-muted">{t(`home.steps.${step.id}.desc`)}</p>}
              </div>
              {step === next && (
                <Button size="sm" to={step.to}>
                  {t(`home.steps.${step.id}.action`)}
                </Button>
              )}
            </li>
          );
        })}
      </Card>
    </Section>
  );
}
