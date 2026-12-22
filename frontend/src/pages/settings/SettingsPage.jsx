import { useT } from "../../i18n/index.jsx";
import { Page } from "../../ui/index.js";

const SECTIONS = ["general", "folders", "keys", "modules", "about"];

export default function SettingsPage() {
  const t = useT();
  return (
    <Page
      title={t("settings.title")}
      tabs={SECTIONS.map((id) => ({ to: `/settings/${id}`, label: t(`settings.tab.${id}`) }))}
    />
  );
}
