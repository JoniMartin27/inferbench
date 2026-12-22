// Prueba en marcha, suelta o dentro de una comparación de versiones (barrido). Funciones puras.

// Quita las filas de una prueba. Se llama en su evento `start`: al reengancharse, el backend
// vuelve a mandar los resultados que ya tenía.
export function dropRun(rows, runId) {
  return rows.filter((r) => r.run_id !== runId);
}

export function addResult(rows, run, result) {
  const row = { ...result, run_id: run.run_id, quant: run.quant };
  const i = rows.findIndex((r) => r.run_id === row.run_id && r.prompt_id === row.prompt_id);
  if (i < 0) return [...rows, row];
  return rows.map((r, j) => (j === i ? row : r));
}

// Pruebas del barrido que ya terminaron y de las que falta el resultado completo: la app se
// recargó a mitad, o duraron menos que el intervalo del sondeo.
export function sweepRunsToLoad(sweep, settled) {
  return sweep.runs.filter((r) => r.run_id !== sweep.current && !settled.has(r.run_id));
}

// Qué hacer cuando se corta el stream sin haber llegado `done`. `active` es la respuesta de
// /active, o null si el backend tampoco contesta.
export function afterStreamLoss(runId, active) {
  if (!active) return "retry";
  return active.runs?.some((r) => r.run_id === runId) ? "resume" : "finished";
}

// Prueba a la que engancharse al arrancar. Las de un barrido las lleva el propio barrido.
export function runToRecover(active) {
  if (active?.sweep && !active.sweep.completed) return null;
  return active?.runs?.[0] ?? null;
}

// --- Progreso ------------------------------------------------------------------------------
// step: waiting → install → download → start → measure. Los eventos llegan en ese orden, y se
// saltan los que no hacen falta (motor ya instalado, modelo ya en disco…).
export const STEPS = ["install", "download", "start", "measure"];
export const INITIAL_PROGRESS = { step: "waiting", total: 0, prompt: null };

export function reduceProgress(state, evt) {
  switch (evt.type) {
    case "start":
      return { ...INITIAL_PROGRESS, total: evt.total || 0, step: "start" };
    case "engine.install":
      return {
        ...state,
        step: "install",
        phase: evt.phase,
        downloaded: evt.downloaded ?? null,
        size: evt.size ?? null,
        pct: evt.pct ?? null,
      };
    case "model.download":
      return {
        ...state,
        step: "download",
        phase: evt.phase,
        name: evt.name ?? state.name ?? null,
        downloaded: evt.downloaded ?? null,
        size: evt.size ?? null,
        pct: evt.pct ?? null,
        attempt: evt.attempt ?? null,
        max: evt.max ?? null,
      };
    case "engine.start":
      return { ...state, step: "start", pct: null };
    case "engine.ready":
      return { ...state, step: "measure", pct: null };
    case "phase":
      if (evt.phase === "load") {
        return { ...state, step: "measure", prompt: evt.prompt, ttft: null, tps: null, iter: 0, pct: null };
      }
      if (evt.phase === "warmup") return { ...state, step: "measure", warmup: true };
      if (evt.phase === "sample") {
        return { ...state, step: "measure", warmup: false, iter: evt.iter, iters: evt.iters };
      }
      if (evt.phase === "ttft") return { ...state, ttft: evt.ttft_ms };
      return state;
    case "tokens":
      // Conserva el `ttft`, que llega antes que el primer `tokens`.
      return { ...state, step: "measure", tokens: evt.current, target: evt.target, tps: evt.tps_current };
    default:
      return state;
  }
}

// El backend mide con Q4_K_M si la versión pedida no se puede descargar, y solo lo dice en un
// log: sin esto, los resultados saldrían con la etiqueta equivocada.
export function fallbackQuant(evt) {
  const m = evt.type === "log" && /falling back to ([\w-]+)/i.exec(evt.text || "");
  return m ? m[1] : null;
}
