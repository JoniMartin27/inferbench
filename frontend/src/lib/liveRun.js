// Tabla de resultados en vivo: filas de uno o varios runs (un barrido tiene uno por
// cuantización). Funciones puras.

// Quita las filas de un run. Se llama en su evento `start`: al reengancharse, el backend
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

// Runs del barrido que ya terminaron y de los que la tabla no tiene el resultado completo:
// la app se recargó a mitad, o duraron menos que el intervalo del sondeo.
export function sweepRunsToLoad(sweep, settled) {
  return sweep.runs.filter((r) => r.run_id !== sweep.current && !settled.has(r.run_id));
}

// Qué hacer cuando se corta el stream sin haber llegado `done`. `active` es la respuesta de
// /active, o null si el backend tampoco contesta.
export function afterStreamLoss(runId, active) {
  if (!active) return "retry";
  return active.runs?.some((r) => r.run_id === runId) ? "resume" : "finished";
}

// Run al que engancharse al arrancar: el que está en marcha. Los de un barrido los lleva el
// sondeo del propio barrido.
export function runToRecover(active) {
  if (active?.sweep && !active.sweep.completed) return null;
  return active?.runs?.[0] ?? null;
}
