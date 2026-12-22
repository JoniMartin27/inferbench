import { useT } from "../../i18n/index.jsx";
import { Page } from "../../ui/index.js";

export default function ResultsPage() {
  const t = useT();
  return <Page title={t("results.title")} lead={t("results.lead")} />;
}
