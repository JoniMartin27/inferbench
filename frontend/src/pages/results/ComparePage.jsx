import { useT } from "../../i18n/index.jsx";
import { Page } from "../../ui/index.js";

export default function ComparePage() {
  const t = useT();
  return <Page title={t("results.title")} back={{ to: "/results", label: t("results.title") }} />;
}
