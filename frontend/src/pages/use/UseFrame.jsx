import { useT } from "../../i18n/index.jsx";
import { Page } from "../../ui/index.js";

// Cabecera común de las dos vistas de Usar.
export function UseFrame({ actions, children }) {
  const t = useT();
  return (
    <Page
      title={t("use.title")}
      lead={t("use.lead")}
      actions={actions}
      tabs={[
        { to: "/use", label: t("use.tab.model") },
        { to: "/use/connect", label: t("use.tab.connect") },
      ]}
    >
      {children}
    </Page>
  );
}
