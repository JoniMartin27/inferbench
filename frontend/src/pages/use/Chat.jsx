import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { SendHorizontal, Settings2, Square, Trash2 } from "lucide-react";
import { useI18n } from "../../i18n/index.jsx";
import { DEFAULT_CHAT_SETTINGS, contextUse } from "../../lib/chat.js";
import { formatNumber } from "../../lib/format.js";
import { useDraft } from "../../state/prefs.jsx";
import { Button, Callout, useConfirm, useStickyBar } from "../../ui/index.js";
import { Turn } from "./Answer.jsx";
import { ChatSettings } from "./ChatSettings.jsx";
import { clearChat, retryLast, sendMessage, stopAnswer, useChat } from "./chatStore.js";

const IDEAS = ["explain", "email", "code"];

function Composer({ value, onChange, onSend, onStop, pending, input }) {
  const { t } = useI18n();
  // Crece con lo que se escribe, hasta un tercio de la ventana.
  useLayoutEffect(() => {
    const el = input.current;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, window.innerHeight / 3)}px`;
  }, [value, input]);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
      }}
      className="flex items-end gap-2"
    >
      <textarea
        ref={input}
        data-first
        rows={1}
        value={value}
        aria-label={t("use.chat.message")}
        aria-describedby="chat-hint"
        placeholder={t("use.chat.placeholder")}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // isComposing: Intro elige una sugerencia del teclado (acentos, japonés…), no envía.
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          onSend();
        }}
        className="min-h-12 flex-1 resize-none rounded-xl border border-control bg-surface px-4 py-2.5 text-fg placeholder:text-muted"
      />
      {pending ? (
        <Button icon={Square} onClick={onStop} className="min-h-12">
          {t("use.chat.stop")}
        </Button>
      ) : (
        <Button type="submit" variant="primary" icon={SendHorizontal} className="min-h-12" disabled={!value.trim()}>
          {t("use.chat.send")}
        </Button>
      )}
    </form>
  );
}

export function Chat({ status }) {
  const { t, lang } = useI18n();
  const confirm = useConfirm();
  const client = useQueryClient();
  const { turns, pending } = useChat();
  const [draft, setDraft] = useDraft("use.message", "");
  const [settings, setSettings] = useDraft("use.settings", DEFAULT_CHAT_SETTINGS);
  const [tuning, setTuning] = useState(false);
  const bar = useStickyBar();
  const input = useRef(null);
  const last = useRef(null);
  const context = status.context;
  const use = contextUse({ turns, system: settings.system, draft, context });

  // Al escribir y al llegar la respuesta, la última pregunta queda arriba y se lee desde ahí.
  const lastTurn = turns.at(-1);
  const lastState = lastTurn && `${lastTurn.id}|${!!lastTurn.answer}|${!!lastTurn.error}`;
  useEffect(() => {
    if (lastState) last.current?.scrollIntoView({ block: "start" });
  }, [lastState]);

  // Un fallo puede ser que el modelo ya no está: se comprueba sin esperar a la próxima consulta.
  const failed = lastTurn?.error;
  useEffect(() => {
    if (failed) client.invalidateQueries({ queryKey: ["serve"] });
  }, [failed, client]);

  const act = (action) => {
    action();
    input.current?.focus();
  };
  const send = () => {
    const text = draft.trim();
    if (!text || pending) return;
    setDraft("");
    act(() => sendMessage(text, settings));
  };
  const clear = async () => {
    const sure = await confirm({
      title: t("use.chat.clearTitle"),
      body: t("use.chat.clearBody"),
      action: t("use.chat.clear"),
      danger: true,
    });
    if (!sure) return;
    clearChat();
    // Después de que el diálogo intente devolver el foco a un botón que ya no está.
    setTimeout(() => input.current?.focus());
  };

  return (
    <section aria-label={t("use.chat.title")} className="flex min-h-[60vh] flex-col">
      <div role="log" aria-label={t("use.chat.title")} aria-busy={!!pending} className="flex flex-1 flex-col gap-8 pb-6">
        {turns.length === 0 ? (
          <div className="m-auto flex max-w-prose flex-col items-center gap-4 py-10 text-center">
            <div>
              <p className="text-lg font-semibold">{t("use.chat.empty")}</p>
              <p className="mt-1 text-muted">{t("use.chat.emptyBody")}</p>
            </div>
            <ul className="flex flex-col items-center gap-2">
              {IDEAS.map((idea) => (
                <li key={idea}>
                  <button
                    type="button"
                    onClick={() => act(() => setDraft(t(`use.chat.ideas.${idea}`)))}
                    className="min-h-10 rounded-xl border border-line bg-surface px-4 py-2 hover:border-control hover:bg-surface-2"
                  >
                    {t(`use.chat.ideas.${idea}`)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          turns.map((turn, i) => (
            <div key={turn.id} ref={i === turns.length - 1 ? last : null} className="scroll-mt-6">
              <Turn
                turn={turn}
                pending={pending?.id === turn.id ? pending : null}
                currentModel={status.model_id}
                onRetry={i === turns.length - 1 && !pending ? () => act(() => retryLast(settings)) : null}
              />
            </div>
          ))
        )}
      </div>

      {/* Siempre a la vista, también con una conversación larga. */}
      <div ref={bar} className="sticky bottom-0 -mx-1 flex flex-col gap-2 border-t border-line bg-bg px-1 pb-4 pt-4">
        {use && use.level !== "ok" && (
          <Callout tone={use.level === "full" ? "bad" : "warn"} live>
            {t(use.level === "full" ? "use.chat.contextFull" : "use.chat.contextHigh", {
              used: formatNumber(use.used, lang),
              context: formatNumber(context, lang),
            })}
          </Callout>
        )}
        <Composer value={draft} onChange={setDraft} onSend={send} onStop={() => act(stopAnswer)} pending={!!pending} input={input} />
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <p id="chat-hint" className="text-sm text-muted">
            {t("use.chat.hint")}
          </p>
          <div className="flex flex-wrap gap-1">
            {turns.length > 0 && (
              <Button size="sm" variant="ghost" icon={Trash2} onClick={clear}>
                {t("use.chat.clear")}
              </Button>
            )}
            <Button size="sm" variant="ghost" icon={Settings2} onClick={() => setTuning(true)}>
              {t("use.settings.open")}
            </Button>
          </div>
        </div>
      </div>
      <ChatSettings open={tuning} onOpenChange={setTuning} settings={settings} onChange={setSettings} />
    </section>
  );
}
