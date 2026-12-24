import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FolderPlus, RefreshCw } from "lucide-react";
import { api } from "../../api/client.js";
import { useI18n } from "../../i18n/index.jsx";
import { humanizeError } from "../../lib/errors.js";
import { localKind } from "../../lib/modelGuide.js";
import {
  cleanPath,
  hasFolder,
  isAbsolutePath,
  rejectedFolders,
  withoutFolder,
} from "../../lib/folders.js";
import { keys, useModelDirs } from "../../state/queries.js";
import {
  Button,
  Card,
  Field,
  Mono,
  QueryState,
  Section,
  TextInput,
  TextLink,
  useToast,
} from "../../ui/index.js";

export function Folders() {
  const { t } = useI18n();
  const toast = useToast();
  const client = useQueryClient();
  const dirs = useModelDirs();
  const [path, setPath] = useState("");
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(null); // ruta que se está añadiendo o quitando
  const form = useRef(null);

  // El backend recibe la lista entera y solo devuelve las carpetas que existen.
  const save = async (list) => {
    const { saved } = await api.saveModelDirs(list);
    await Promise.all([
      client.invalidateQueries({ queryKey: keys.modelDirs }),
      client.invalidateQueries({ queryKey: keys.localModels }),
    ]);
    return rejectedFolders(list, saved);
  };

  const add = async (event) => {
    event.preventDefault();
    const folder = cleanPath(path);
    if (!folder || saving) return;
    const extra = dirs.data.extra;
    if (!isAbsolutePath(folder)) return setError(t("settings.folders.notAbsolute"));
    if (hasFolder([...extra, ...dirs.data.known], folder)) return setError(t("settings.folders.repeated"));
    setError(null);
    setSaving(folder);
    try {
      const rejected = await save([...extra, folder]);
      if (hasFolder(rejected, folder)) setError(t("settings.folders.rejected", { path: folder }));
      else {
        setPath("");
        toast.ok(t("settings.folders.added"));
      }
      const lost = withoutFolder(rejected, folder);
      if (lost.length) toast.info(t("settings.folders.lost", { path: lost.join(", ") }));
    } catch (e) {
      setError(humanizeError(e, t));
    } finally {
      setSaving(null);
    }
  };

  const remove = async (folder) => {
    setSaving(folder);
    try {
      await save(withoutFolder(dirs.data.extra, folder));
      toast.ok(t("settings.folders.removed"));
      form.current?.querySelector("input")?.focus(); // la fila desaparece: el foco va a algo que sigue ahí
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(null);
    }
  };

  return (
    <QueryState query={dirs}>
      {({ known, extra, extra_dirs_file: file }) => (
        <>
          <Section title={t("settings.folders.title")} description={t("settings.folders.description")}>
            <form ref={form} onSubmit={add} className="flex max-w-2xl flex-col gap-3">
              <Field label={t("settings.folders.path")} help={t("settings.folders.pathHelp")} error={error}>
                <TextInput
                  mono
                  value={path}
                  onChange={(v) => {
                    setPath(v);
                    setError(null);
                  }}
                />
              </Field>
              <div>
                <Button type="submit" variant="primary" icon={FolderPlus} loading={!!saving && saving === cleanPath(path)}>
                  {t("settings.folders.add")}
                </Button>
              </div>
            </form>
            {extra.length ? (
              <Card as="ul" padded={false} className="divide-y divide-line">
                {extra.map((folder) => (
                  <li key={folder} className="flex items-center justify-between gap-4 px-5 py-3">
                    <Mono className="min-w-0 break-all">{folder}</Mono>
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={saving === folder}
                      onClick={() => remove(folder)}
                      aria-label={t("settings.folders.removeFolder", { path: folder })}
                    >
                      {t("settings.folders.remove")}
                    </Button>
                  </li>
                ))}
              </Card>
            ) : (
              <p className="text-muted">{t("settings.folders.none")}</p>
            )}
            {file && (
              <p className="break-words text-sm text-muted">
                {t("settings.folders.savedIn")} <Mono>{file}</Mono>
              </p>
            )}
          </Section>
          <Section title={t("settings.folders.known")} description={t("settings.folders.knownDesc")}>
            {known.length ? (
              <Card as="ul" padded={false} className="divide-y divide-line">
                {known.map((folder) => (
                  <li key={folder} className="break-all px-5 py-2.5">
                    <Mono>{folder}</Mono>
                  </li>
                ))}
              </Card>
            ) : (
              <p className="text-muted">{t("settings.folders.knownEmpty")}</p>
            )}
          </Section>
          <Rescan />
        </>
      )}
    </QueryState>
  );
}

function Rescan() {
  const { t } = useI18n();
  const toast = useToast();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const scan = async () => {
    setBusy(true);
    try {
      const files = await api.localModels(true);
      client.setQueryData(keys.localModels, files);
      client.invalidateQueries({ queryKey: keys.modelDirs });
      toast.ok(t("settings.folders.scanned", { count: files.filter((f) => localKind(f) === "model").length }));
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title={t("settings.folders.scan")} description={t("settings.folders.scanDesc")}>
      <div className="flex flex-wrap items-center gap-4">
        <Button icon={RefreshCw} loading={busy} onClick={scan}>
          {t("settings.folders.scan")}
        </Button>
        <TextLink to="/models/local">{t("settings.folders.seeModels")}</TextLink>
        <span role="status" className="text-muted">
          {busy ? t("settings.folders.scanning") : ""}
        </span>
      </div>
    </Section>
  );
}
