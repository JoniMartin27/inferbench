// Seguimiento de la prueba en marcha y, al acabar, su conclusión.
import { useRef } from "react";
import { Gauge } from "lucide-react";
import { useT } from "../../i18n/index.jsx";
import { currentStep, stepsFor } from "../../lib/measureSummary.js";
import { useBenchmark } from "../../state/benchmark.jsx";
import { useModules } from "../../state/modules.jsx";
import { Button, EmptyState } from "../../ui/index.js";
import { FinishedView } from "./FinishedView.jsx";
import { MeasureFrame } from "./MeasureFrame.jsx";
import { RunningView } from "./RunningView.jsx";
import { useRescueFocus } from "./useRescueFocus.js";

// Lo que se anuncia al lector de pantalla: el cambio de paso y el final, no cada token.
function useAnnouncement({ busy, last, progress, config, reconnecting, sweep }) {
  const t = useT();
  if (busy) {
    if (reconnecting) return t("shell.run.reconnecting");
    // Entre una versión y la siguiente no hay ninguna prueba en marcha: no se espera turno.
    if (sweep && progress.step === "waiting") return t("measure.live.preparing");
    return t(`domain.step.${currentStep(progress, stepsFor(config)) ?? "waiting"}`);
  }
  if (!last) return "";
  if (last.cancelled) return t("measure.done.cancelled");
  return t(last.failed ? "measure.done.failed" : "measure.done.finished");
}

export default function LivePage() {
  const t = useT();
  const benchmark = useBenchmark();
  const { busy, last } = benchmark;
  const { isEnabled } = useModules();
  const announcement = useAnnouncement(benchmark);

  // «Detener» desaparece al terminar: si tenía el foco, pasa a la conclusión.
  const conclusion = useRef(null);
  useRescueFocus(conclusion, busy);

  return (
    <MeasureFrame>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {busy && <RunningView />}
      {!busy && last && <FinishedView headingRef={conclusion} />}
      {!busy && !last && (
        <EmptyState
          icon={Gauge}
          title={t("measure.live.empty.title")}
          action={
            <>
              <Button variant="primary" to="/measure">
                {t("measure.live.empty.action")}
              </Button>
              {isEnabled("history") && <Button to="/results">{t("measure.live.empty.results")}</Button>}
            </>
          }
        >
          {t("measure.live.empty.body")}
        </EmptyState>
      )}
    </MeasureFrame>
  );
}
