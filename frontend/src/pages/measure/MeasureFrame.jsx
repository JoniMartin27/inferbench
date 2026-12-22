import { useT } from "../../i18n/index.jsx";
import { Page } from "../../ui/index.js";

// Cabecera común de las tres vistas de Medir.
export function MeasureFrame({ lead, actions, children }) {
  const t = useT();
  return (
    <Page
      title={t("measure.title")}
      lead={lead ?? t("measure.lead")}
      actions={actions}
      tabs={[
        { to: "/measure", label: t("measure.tab.new") },
        { to: "/measure/live", label: t("measure.tab.live") },
        { to: "/measure/compression", label: t("measure.tab.compression") },
      ]}
    >
      {children}
    </Page>
  );
}
