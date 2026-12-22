import { useRef } from "react";
import { Lock } from "lucide-react";
import { useI18n } from "../../i18n/index.jsx";
import { translateDetail } from "../../lib/errors.js";
import { alsoTurnsOff, alsoTurnsOn } from "../../lib/moduleToggle.js";
import { useModules } from "../../state/modules.jsx";
import { Card, Loading, Section, Switch, useConfirm, useToast } from "../../ui/index.js";

export function Modules() {
  const { t } = useI18n();
  const { modules, setModule } = useModules();
  const toast = useToast();
  const confirm = useConfirm();
  const pending = useRef(false);
  if (!modules) return <Loading />;

  const name = (id) => t(`domain.module.name.${id}`);
  const names = (ids) => ids.map(name).join(", ");

  const toggle = async (module, enabled) => {
    // Los interruptores no se deshabilitan mientras tanto: el foco se quedaría sin sitio.
    if (pending.current) return;
    const dragged = enabled ? [] : alsoTurnsOff(modules, module.id);
    if (
      dragged.length &&
      !(await confirm({
        title: t("settings.modules.confirm.title", { name: name(module.id) }),
        body: t("settings.modules.confirm.body", { names: names(dragged) }),
        action: t("settings.modules.confirm.action"),
        danger: true,
      }))
    ) {
      return;
    }
    pending.current = true;
    try {
      const { changed } = await setModule(module.id, enabled);
      const ids = changed.length ? changed : [module.id];
      toast.ok(t(enabled ? "settings.modules.on" : "settings.modules.off", { names: names(ids) }));
    } catch (e) {
      toast.error(e);
    } finally {
      pending.current = false;
    }
  };

  const optional = modules.filter((m) => !m.core);
  const core = modules.filter((m) => m.core);

  return (
    <>
      <Section title={t("settings.modules.optional")} description={t("settings.modules.intro")}>
        <Card as="ul" padded={false} className="divide-y divide-line">
          {optional.map((m) => {
            const wakes = m.enabled ? [] : alsoTurnsOn(modules, m.id);
            const drags = m.enabled ? alsoTurnsOff(modules, m.id) : [];
            // Ocupada: se dice aquí el motivo en vez de dejar que falle al pulsar.
            const busy = m.enabled && m.busy;
            const notes = [
              m.requires.length && t("settings.modules.needs", { names: names(m.requires) }),
              wakes.length && t("settings.modules.wakes", { names: names(wakes) }),
              drags.length && t("settings.modules.drags", { names: names(drags) }),
              m.id === "lookspan" && t("settings.modules.lookspan"),
              busy && t("settings.modules.busy", { reason: translateDetail(m.busy, t) }),
            ].filter(Boolean);
            return (
              <li key={m.id} className="px-5 py-4">
                <Switch
                  checked={m.enabled}
                  onChange={(enabled) => toggle(m, enabled)}
                  disabled={!!busy}
                  label={name(m.id)}
                  help={[t(`domain.module.desc.${m.id}`), ...notes].map((line) => (
                    <span key={line} className="block">
                      {line}
                    </span>
                  ))}
                />
              </li>
            );
          })}
        </Card>
      </Section>
      <Section title={t("settings.modules.core")} description={t("settings.modules.coreDesc")}>
        <Card as="ul" padded={false} className="divide-y divide-line">
          {core.map((m) => (
            <li key={m.id} className="flex items-start gap-3 px-5 py-3">
              <Lock size={18} className="mt-1 shrink-0 text-muted" aria-hidden />
              <div>
                <p className="font-semibold">{name(m.id)}</p>
                <p className="text-sm text-muted">{t(`domain.module.desc.${m.id}`)}</p>
              </div>
            </li>
          ))}
        </Card>
      </Section>
    </>
  );
}
