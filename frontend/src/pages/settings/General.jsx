import { LANGUAGES, useI18n } from "../../i18n/index.jsx";
import { THEMES, useTheme } from "../../state/prefs.jsx";
import { FieldGroup, Section, Segmented } from "../../ui/index.js";

export function General() {
  const { t, lang, setLang } = useI18n();
  const { theme, setTheme } = useTheme();
  return (
    <Section title={t("settings.general.appearance")}>
      <FieldGroup label={t("settings.general.theme")} help={t("settings.general.themeHelp")}>
        <Segmented
          label={t("settings.general.theme")}
          value={theme}
          onChange={setTheme}
          options={THEMES.map((value) => ({ value, label: t(`settings.general.${value}`) }))}
        />
      </FieldGroup>
      <FieldGroup label={t("settings.general.language")} className="mt-2">
        <Segmented
          label={t("settings.general.language")}
          value={lang}
          onChange={setLang}
          // Cada idioma, escrito en su propio idioma.
          options={LANGUAGES.map(({ code, label }) => ({
            value: code,
            label: <span lang={code}>{label}</span>,
          }))}
        />
      </FieldGroup>
    </Section>
  );
}
