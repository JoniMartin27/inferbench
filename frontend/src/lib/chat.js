// Conversación con el modelo cargado: qué se envía, cuánto ocupa y cómo se pinta. Puro.
//
// Una vuelta es { id, user, answer, error, stopped }:
//   answer: { text, tps, tokens, total, model, cut } | null mientras se espera o si falló.

export const DEFAULT_CHAT_SETTINGS = { system: "", temperature: "0.7", maxTokens: 1024 };
// Longitudes entre las que se elige, en tokens.
export const LENGTHS = [256, 512, 1024, 2048, 4096];

const isAnswered = (turn) => !!turn.answer?.text;

// El servidor no recuerda nada: cada petición lleva la conversación entera. Lo que falló o se
// detuvo no se envía, porque el modelo vería dos preguntas seguidas sin respuesta.
export function buildMessages(turns, system = "") {
  const messages = system.trim() ? [{ role: "system", content: system.trim() }] : [];
  turns.forEach((turn, i) => {
    const pending = i === turns.length - 1;
    if (!isAnswered(turn) && !pending) return;
    messages.push({ role: "user", content: turn.user });
    // Lo que el modelo pensó en voz alta no se le devuelve: ocupa sitio y lo confunde.
    if (isAnswered(turn)) messages.push({ role: "assistant", content: splitThinking(turn.answer.text).text });
  });
  return messages;
}

export function temperatureOf(value) {
  const n = Number(value);
  return value !== "" && value != null && Number.isFinite(n) && n >= 0 && n <= 2 ? n : null;
}

export function buildChatBody(turns, settings) {
  return {
    messages: buildMessages(turns, settings.system),
    temperature: temperatureOf(settings.temperature) ?? Number(DEFAULT_CHAT_SETTINGS.temperature),
    max_tokens: settings.maxTokens,
  };
}

export function answerFrom(reply, maxTokens) {
  const tokens = reply.usage?.completion_tokens ?? null;
  return {
    text: reply.content,
    tps: reply.tps ?? null,
    tokens,
    total: reply.usage?.total_tokens ?? null,
    model: reply.model_id ?? null,
    // El backend no dice por qué paró; si agotó el límite, se cortó.
    cut: tokens != null && tokens >= maxTokens,
  };
}

// Aproximado: entre 3 y 4 letras por token según el idioma.
export const estimateTokens = (text) => Math.ceil(String(text || "").length / 3.5);

/*
  Cuánta memoria de conversación ocupará el próximo mensaje. Con una respuesta ya recibida se
  parte de la cuenta real del motor; sin ella, de la estimación.
  → { used, share: 0..1, level: "ok" | "high" | "full" } o null si no se sabe el contexto.
*/
export function contextUse({ turns, system = "", draft = "", context }) {
  if (!context) return null;
  const last = turns.findLastIndex((t) => t.answer?.total != null);
  const rest = turns.slice(last + 1).filter(isAnswered);
  const known = last >= 0 ? turns[last].answer.total : estimateTokens(system);
  const used =
    known +
    rest.reduce((sum, t) => sum + estimateTokens(t.user) + estimateTokens(t.answer.text), 0) +
    estimateTokens(draft);
  const share = used / context;
  return { used, share, level: share >= 0.95 ? "full" : share >= 0.75 ? "high" : "ok" };
}

// Fallo del chat → clave de use.chat.failure.*, o null para enseñar el error tal cual.
export function chatFailure(message) {
  if (/exceeds? the available context|context size|context length/i.test(message)) return "context";
  if (/tokens thinking/i.test(message)) return "thinking";
  if (/timed? ?out|ReadTimeout|Could not reach the served engine:\s*"?\}?$/i.test(message)) return "timeout";
  if (/no longer running|No model is ready|could not reach the served engine/i.test(message)) return "gone";
  return null;
}

// --- Pintar la respuesta sin HTML ---------------------------------------------------------------
// Algunos modelos escriben su razonamiento entre <think> y </think> antes de contestar.
export function splitThinking(text) {
  const m = /^\s*<think>([\s\S]*?)(?:<\/think>|$)([\s\S]*)$/i.exec(text || "");
  return m ? { thinking: m[1].trim(), text: m[2].trim() } : { thinking: "", text: text || "" };
}

// Bloques: { type: "code", lang, text } | { type: "heading" | "text", text }
export function parseBlocks(text) {
  const blocks = [];
  let lines = [];
  let code = null;
  const flush = () => {
    const joined = lines.join("\n").replace(/^\n+|\s+$/g, "");
    if (joined) blocks.push({ type: "text", text: joined });
    lines = [];
  };
  for (const line of String(text || "").split(/\r?\n/)) {
    const fence = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/.exec(line);
    if (code) {
      if (fence && !fence[2] && fence[1][0] === code.mark[0] && fence[1].length >= code.mark.length) {
        blocks.push({ type: "code", lang: code.lang, text: code.lines.join("\n") });
        code = null;
      } else code.lines.push(line);
    } else if (fence) {
      flush();
      code = { mark: fence[1], lang: fence[2], lines: [] };
    } else {
      const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
      if (heading) {
        flush();
        blocks.push({ type: "heading", text: heading[1] });
      } else lines.push(line);
    }
  }
  // Una respuesta cortada a mitad de un bloque sigue siendo código.
  if (code) blocks.push({ type: "code", lang: code.lang, text: code.lines.join("\n") });
  flush();
  return blocks;
}

// Trozos de una línea de texto: { type: "text" | "bold" | "code", text }
export function parseInline(text) {
  const out = [];
  let end = 0;
  for (const m of String(text).matchAll(/`([^`\n]+)`|\*\*([^\s*](?:[^\n]*?[^\s*])?)\*\*/g)) {
    if (m.index > end) out.push({ type: "text", text: text.slice(end, m.index) });
    out.push(m[1] != null ? { type: "code", text: m[1] } : { type: "bold", text: m[2] });
    end = m.index + m[0].length;
  }
  if (end < text.length) out.push({ type: "text", text: text.slice(end) });
  return out;
}
