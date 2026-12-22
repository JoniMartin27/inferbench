// La conversación vive fuera de React: la respuesta tiene que llegar aunque se cambie de página
// mientras el modelo escribe. Se guarda en sessionStorage, como los borradores (useDraft).
import { useSyncExternalStore } from "react";
import { api } from "../../api/client.js";
import { answerFrom, buildChatBody } from "../../lib/chat.js";

const KEY = "inferbench:draft:use.chat";

function restore() {
  try {
    const turns = JSON.parse(sessionStorage.getItem(KEY)) ?? [];
    // Al recargar se pierde la petición en curso.
    return turns.map((t) => (t.answer || t.error ? t : { ...t, stopped: true }));
  } catch {
    return [];
  }
}

let state = { turns: restore(), pending: null }; // pending: { id, since } | null
let request = null;
const listeners = new Set();

function set(next) {
  state = { ...state, ...next };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(state.turns));
  } catch {
    // sin sitio o sin permiso: la conversación sigue en memoria
  }
  listeners.forEach((l) => l());
}

const update = (id, changes) => state.turns.map((t) => (t.id === id ? { ...t, ...changes } : t));

async function ask(id, settings) {
  const mine = new AbortController();
  request = mine;
  set({ turns: update(id, { answer: null, error: null, stopped: false }), pending: { id, since: Date.now() } });
  let changes;
  try {
    const reply = await api.serveChat(buildChatBody(state.turns, settings), mine.signal);
    changes = { answer: answerFrom(reply, settings.maxTokens) };
  } catch (e) {
    changes = mine.signal.aborted ? { stopped: true } : { error: e.message };
  }
  if (request !== mine) return; // se detuvo o se borró: ya no es de esta petición
  request = null;
  set({ turns: update(id, changes), pending: null });
}

export function sendMessage(text, settings) {
  const id = crypto.randomUUID();
  state = { ...state, turns: [...state.turns, { id, user: text, answer: null }] };
  return ask(id, settings);
}

// Solo la última vuelta: las anteriores ya forman parte de lo que vino después.
export const retryLast = (settings) => ask(state.turns.at(-1).id, settings);

export function stopAnswer() {
  const { pending } = state;
  request?.abort();
  request = null;
  if (pending) set({ turns: update(pending.id, { stopped: true }), pending: null });
}

export function clearChat() {
  request?.abort();
  request = null;
  set({ turns: [], pending: null });
}

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useChat = () => useSyncExternalStore(subscribe, () => state);
