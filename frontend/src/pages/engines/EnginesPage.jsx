import { useT } from "../../i18n/index.jsx";
import { Page } from "../../ui/index.js";

export default function EnginesPage() {
  const t = useT();
  return <Page title={t("engines.title")} lead={t("engines.lead")} />;
}
