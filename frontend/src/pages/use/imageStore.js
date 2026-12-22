// Imágenes de la sesión, fuera de React para que lleguen aunque se cambie de página. Solo en
// memoria: pesan demasiado para sessionStorage.
import { useSyncExternalStore } from "react";
import { api } from "../../api/client.js";
import { addImage } from "../../lib/serveForm.js";

let state = { images: [], pending: null, error: null }; // pending: { since, prompt } | null
let request = null;
const listeners = new Set();
const set = (next) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};

// → true si ha salido.
export async function createImage(body) {
  const mine = new AbortController();
  request = mine;
  set({ pending: { since: Date.now(), prompt: body.prompt }, error: null });
  try {
    const image = await api.serveGenerate(body, mine.signal);
    if (request !== mine) return false;
    set({ images: addImage(state.images, { ...image, id: crypto.randomUUID(), prompt: body.prompt }), pending: null });
    return true;
  } catch (e) {
    if (request === mine) set({ pending: null, error: e });
    return false;
  } finally {
    if (request === mine) request = null;
  }
}

export function stopImage() {
  request?.abort();
  request = null;
  set({ pending: null });
}

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useImages = () => useSyncExternalStore(subscribe, () => state);
