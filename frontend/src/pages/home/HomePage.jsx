import { useT } from "../../i18n/index.jsx";
import { Page } from "../../ui/index.js";

export default function HomePage() {
  const t = useT();
  return <Page title={t("home.title")} lead={t("home.lead")} />;
}
