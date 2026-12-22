import { useT } from "../../i18n/index.jsx";
import { Page } from "../../ui/index.js";

// Cabecera común de las tres vistas de Modelos.
export function ModelsFrame({ actions, children }) {
  const t = useT();
  return (
    <Page
      title={t("models.title")}
      lead={t("models.lead")}
      actions={actions}
      tabs={[
        { to: "/models", label: t("models.tab.explore") },
        { to: "/models/local", label: t("models.tab.local") },
        { to: "/models/strongest", label: t("models.tab.strongest") },
      ]}
    >
      {children}
    </Page>
  );
}
