// Streams SSE del backend. Los eventos y su orden están en docs/FRONTEND.md.
import { API_BASE } from "./client.js";
import { parseSseData } from "../lib/sse.js";

const BENCHMARK_EVENTS = [
  "start",
  "phase",
  "tokens",
  "result",
  "log",
  "done",
  "engine.install",
  "model.download",
  "engine.start",
  "engine.ready",
];

// `stream_error` = el stream se cortó antes de `done`. No significa que la prueba haya
// muerto: lo decide quien escucha preguntando a /active.
export function subscribeBenchmark(runId, onEvent, { resume = false } = {}) {
  const es = new EventSource(
    `${API_BASE}/api/benchmark/${encodeURIComponent(runId)}/stream${resume ? "?resume=true" : ""}`,
  );
  let finished = false;
  const handle = (e) => {
    let evt;
    try {
      evt = JSON.parse(e.data);
    } catch {
      evt = { type: e.type, raw: e.data };
    }
    if (!evt.type) evt.type = e.type; // el `done` de cierre llega sin tipo
    if (evt.type === "done") finished = true;
    onEvent(evt);
  };
  for (const name of BENCHMARK_EVENTS) es.addEventListener(name, handle);
  es.onerror = () => {
    es.close();
    if (finished) return;
    finished = true;
    onEvent({ type: "stream_error" });
  };
  return () => es.close();
}

// La cola del backend admite UN oyente por medida: solo se suscribe `state/quality.jsx`.
export function subscribeQuality(job, onEvent) {
  const es = new EventSource(`${API_BASE}/api/quality/measure/${encodeURIComponent(job)}/stream`);
  es.onmessage = (e) => {
    try {
      onEvent(JSON.parse(e.data));
    } catch {
      /* línea que no es JSON: no hay nada que contar */
    }
  };
  // El servidor cierra sin evento propio, y EventSource reconectaría solo.
  es.onerror = () => {
    es.close();
    onEvent({ type: "stream_closed" });
  };
  return () => es.close();
}

// Es un POST, y EventSource solo sabe hacer GET: se lee el stream a mano.
export async function installEngine(engineId, onEvent, signal) {
  const path = `/api/engines/${encodeURIComponent(engineId)}/install`;
  const res = await fetch(`${API_BASE}${path}`, { method: "POST", signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${path}: ${await res.text().catch(() => "")}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      // El backend separa los eventos con \r\n: sin normalizar no se reconocía ninguno.
      buf = (buf + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const evt = parseSseData(buf.slice(0, idx));
        buf = buf.slice(idx + 2);
        if (!evt) continue;
        // El fallo llega dentro del stream (el HTTP ya fue 200): sin convertirlo en error,
        // quien llama sigue adelante como si se hubiera instalado.
        if (evt.phase === "error") throw new Error(evt.message);
        onEvent(evt);
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}
