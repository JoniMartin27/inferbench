import { useI18n } from "../../i18n/index.jsx";
import { DEFAULT_CHAT_SETTINGS, LENGTHS, temperatureOf } from "../../lib/chat.js";
import { formatNumber, tokensToWords } from "../../lib/format.js";
import { Button, Dialog, Field, NumberInput, Select, TextArea } from "../../ui/index.js";

// Cada cambio se guarda al momento; no hay nada que confirmar.
export function ChatSettings({ open, onOpenChange, settings, onChange }) {
  const { t, lang } = useI18n();
  const set = (key) => (value) => onChange({ ...settings, [key]: value });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("use.settings.title")}
      description={t("use.settings.note")}
      footer={
        <>
          <Button onClick={() => onChange(DEFAULT_CHAT_SETTINGS)}>{t("use.settings.reset")}</Button>
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            {t("common.close")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-6">
        <Field label={t("use.settings.system")} help={t("use.settings.systemHelp")} term="systemPrompt" optional>
          <TextArea rows={4} value={settings.system} onChange={set("system")} placeholder={t("use.settings.systemPlaceholder")} />
        </Field>
        <Field
          label={t("use.settings.temperature")}
          help={t("use.settings.temperatureHelp")}
          term="temperature"
          error={temperatureOf(settings.temperature) == null && t("use.settings.temperatureError")}
        >
          <NumberInput min={0} max={2} step={0.1} value={settings.temperature} onChange={set("temperature")} />
        </Field>
        <Field label={t("use.settings.length")} term="token">
          <Select
            value={String(settings.maxTokens)}
            onChange={(v) => set("maxTokens")(Number(v))}
            options={LENGTHS.map((n) => ({
              value: String(n),
              label: t("use.settings.lengthOption", {
                tokens: formatNumber(n, lang),
                words: formatNumber(tokensToWords(n), lang),
              }),
            }))}
          />
        </Field>
      </div>
    </Dialog>
  );
}
