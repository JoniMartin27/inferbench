import { useI18n } from "../../i18n/index.jsx";
import { DEFAULT_COMPAT } from "../../lib/domain.js";
import { useModules } from "../../state/modules.jsx";
import { useCompat } from "../../state/queries.js";
import { Button, Page } from "../../ui/index.js";
import { FirstSteps } from "./FirstSteps.jsx";
import { Machine } from "./Machine.jsx";
import { RecentRuns } from "./RecentRuns.jsx";
import { Recommended } from "./Recommended.jsx";

export default function HomePage() {
  const { t } = useI18n();
  const { isEnabled } = useModules();
  // El mismo supuesto para el resumen y las recomendaciones: un veredicto, no dos.
  const compat = useCompat({ engine: "llamacpp", ...DEFAULT_COMPAT });
  return (
    <Page
      title={t("home.title")}
      lead={t("home.lead")}
      actions={
        isEnabled("benchmark") ? (
          <Button variant="primary" to="/measure">
            {t("common.measure")}
          </Button>
        ) : (
          <Button variant="primary" to="/models">
            {t("home.chooseModel")}
          </Button>
        )
      }
    >
      <Machine compat={compat} />
      <FirstSteps />
      <Recommended compat={compat} />
      {isEnabled("history") && <RecentRuns />}
    </Page>
  );
}
