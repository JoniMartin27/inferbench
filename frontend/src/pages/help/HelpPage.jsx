import { useT } from "../../i18n/index.jsx";
import { Page } from "../../ui/index.js";

export default function HelpPage() {
  const t = useT();
  return <Page title={t("help.title")} lead={t("help.lead")} />;
}
