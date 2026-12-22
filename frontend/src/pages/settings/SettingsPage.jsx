import { Navigate, useParams } from "react-router";
import { useI18n } from "../../i18n/index.jsx";
import { Page } from "../../ui/index.js";
import { About } from "./About.jsx";
import { Folders } from "./Folders.jsx";
import { General } from "./General.jsx";
import { Keys } from "./Keys.jsx";
import { Modules } from "./Modules.jsx";

const SECTIONS = { general: General, folders: Folders, keys: Keys, modules: Modules, about: About };

export default function SettingsPage() {
  const { t } = useI18n();
  const { section } = useParams();
  const Content = Object.hasOwn(SECTIONS, section) ? SECTIONS[section] : null;
  if (!Content) return <Navigate to="/settings/general" replace />;
  return (
    <Page
      title={t("settings.title")}
      tabs={Object.keys(SECTIONS).map((id) => ({ to: `/settings/${id}`, label: t(`settings.tab.${id}`) }))}
    >
      <Content />
    </Page>
  );
}
