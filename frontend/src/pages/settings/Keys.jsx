import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, CircleDashed } from "lucide-react";
import { api } from "../../api/client.js";
import { useI18n } from "../../i18n/index.jsx";
import { humanizeError, httpStatus } from "../../lib/errors.js";
import { ModuleOff } from "../../layout/Shell.jsx";
import { useModules } from "../../state/modules.jsx";
import { keys, useApiKeys } from "../../state/queries.js";
import {
  Badge,
  Button,
  Callout,
  Card,
  Field,
  PasswordInput,
  QueryState,
  TextLink,
  useConfirm,
  useToast,
} from "../../ui/index.js";

// Solo dominios oficiales de cada proveedor.
const PROVIDERS = [
  { id: "openai", name: "OpenAI", url: "https://platform.openai.com/api-keys" },
  { id: "anthropic", name: "Anthropic", url: "https://console.anthropic.com/settings/keys" },
  { id: "openrouter", name: "OpenRouter", url: "https://openrouter.ai/settings/keys" },
  { id: "nvidia", name: "NVIDIA NIM", url: "https://build.nvidia.com/settings/api-keys" },
];

export function Keys() {
  const { t } = useI18n();
  const { isEnabled } = useModules();
  const saved = useApiKeys();
  if (!isEnabled("cloud_keys")) return <ModuleOff id="cloud_keys" />;
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-prose">{t("settings.keys.intro")}</p>
      <QueryState query={saved}>
        {(has) => (
          <Card as="ul" padded={false} className="divide-y divide-line">
            {PROVIDERS.map((provider) => (
              <Provider key={provider.id} provider={provider} saved={!!has[provider.id]} />
            ))}
          </Card>
        )}
      </QueryState>
    </div>
  );
}

function Provider({ provider: { id, name, url }, saved }) {
  const { t } = useI18n();
  const toast = useToast();
  const confirm = useConfirm();
  const client = useQueryClient();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(null); // "save" | "delete"
  const [error, setError] = useState(null);
  const form = useRef(null);
  const vars = { provider: name };
  const ask = (which) =>
    confirm({
      title: t(`settings.keys.${which}.title`, vars),
      body: t(`settings.keys.${which}.body`),
      action: t(`settings.keys.${which}.action`),
      danger: true,
    });

  const save = async (event) => {
    event.preventDefault();
    if (busy) return;
    if (!key.trim()) return setError(t("settings.keys.empty"));
    if (saved && !(await ask("confirmReplace"))) return;
    setBusy("save");
    setError(null);
    try {
      await api.saveKey(id, key.trim());
      setKey("");
      await client.invalidateQueries({ queryKey: keys.apiKeys });
      toast.ok(t("settings.keys.savedToast", vars));
    } catch (e) {
      // 503: no hay llavero. El backend lo cuenta solo en castellano.
      setError(httpStatus(e) === 503 ? t("settings.keys.noKeyring") : humanizeError(e, t));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!(await ask("confirmRemove"))) return;
    setBusy("delete");
    setError(null);
    try {
      await api.deleteKey(id);
      await client.invalidateQueries({ queryKey: keys.apiKeys });
      toast.ok(t("settings.keys.removedToast", vars));
      form.current?.querySelector("input")?.focus(); // el botón pulsado desaparece
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className="flex flex-col gap-3 px-5 py-5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold">{name}</h2>
          <Badge tone={saved ? "ok" : "neutral"} icon={saved ? CheckCircle2 : CircleDashed}>
            {t(saved ? "settings.keys.saved" : "settings.keys.notSaved")}
          </Badge>
        </div>
        <TextLink href={url} className="text-sm">
          {t("settings.keys.get", vars)}
        </TextLink>
      </div>
      <form ref={form} onSubmit={save} noValidate className="flex flex-col gap-3">
        <Field
          label={t(saved ? "settings.keys.replaceField" : "settings.keys.field", vars)}
          help={t("settings.keys.fieldHelp")}
          className="max-w-xl"
        >
          <PasswordInput
            value={key}
            onChange={(v) => {
              setKey(v);
              setError(null);
            }}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            size="sm"
            loading={busy === "save"}
            aria-label={`${t(saved ? "settings.keys.replace" : "settings.keys.save")} (${name})`}
          >
            {t(saved ? "settings.keys.replace" : "settings.keys.save")}
          </Button>
          {saved && (
            <Button
              size="sm"
              variant="danger"
              loading={busy === "delete"}
              onClick={remove}
              aria-label={`${t("settings.keys.remove")} (${name})`}
            >
              {t("settings.keys.remove")}
            </Button>
          )}
        </div>
      </form>
      {error && (
        <Callout tone="bad" live>
          {error}
        </Callout>
      )}
    </li>
  );
}
