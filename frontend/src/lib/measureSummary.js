// Lo que «En curso» cuenta de una prueba: en qué paso va, cómo va cada versión y qué conclusión
// sale al terminar. Puro, para probarlo con `node --test`.
import { ENGINES, isCloud, quantBits } from "./domain.js";
import { STEPS } from "./liveRun.js";
import { average, goodResults } from "./runs.js";

// --- Pasos ----------------------------------------------------------------------------------
// Solo los que existen con ese motor: uno que nunca llega parecería un fallo.
export function stepsFor(config) {
  const engine = config?.engine ?? "llamacpp";
  if (isCloud(engine)) return ["measure"];
  if (engine === "ollama") return ["download", "measure"];
  if (ENGINES[engine]?.group === "docker") return ["start", "measure"];
  return config?.local_path ? STEPS.filter((s) => s !== "download") : STEPS;
}

export function currentStep(progress, steps) {
  if (progress.step === "waiting") return null;
  // El evento `start` deja el paso en «start» antes de preparar nada. Se distingue de cargar el
  // modelo en que todavía no hay `pct`: sin esto los pasos avanzarían y volverían atrás.
  const early = progress.step === "start" && progress.pct === undefined;
  return !early && steps.includes(progress.step) ? progress.step : steps[0];
}

export function stepStates(progress, steps) {
  const at = steps.indexOf(currentStep(progress, steps));
  return steps.map((id, i) => ({
    id,
    state: at < 0 || i > at ? "pending" : i === at ? "current" : "done",
  }));
}

// --- Velocidad en palabras ------------------------------------------------------------------
export const wordsPerSecond = (tps) => (tps == null ? null : tps * 0.75);

// Leyendo en silencio se va a unas 4 palabras por segundo, que son 5 tokens y medio.
export function speedLevel(tps) {
  if (tps == null) return null;
  if (tps >= 30) return "instant";
  if (tps >= 10) return "faster";
  if (tps >= 5) return "reading";
  return "slow";
}

export function summarize(results) {
  return {
    answered: goodResults(results).length,
    failed: results.length - goodResults(results).length,
    tps: average(results, "tps"),
    ttft: average(results, "ttft_ms"),
    quality: average(results, "quality"),
  };
}

// --- Comparación de versiones ----------------------------------------------------------------
/*
  Una fila por versión pedida, en su orden.
  state: pending | running | done | error | cancelled
  measured: la versión que se midió de verdad si no se pudo descargar la pedida.
*/
export function versionRows({ queue, runs, current, results, failures, substitutions, total, cancelled, finished }) {
  return queue.map((quant, i) => {
    const run = runs[i];
    const mine = run ? results.filter((r) => r.run_id === run.run_id) : [];
    let state = "done";
    if (!run) state = cancelled || finished ? "cancelled" : "pending";
    else if (run.run_id === current) state = "running";
    else if (failures.some((f) => f.run_id === run.run_id)) state = "error";
    else if (cancelled && i === runs.length - 1 && mine.length < total) state = "cancelled";
    return {
      quant,
      run_id: run?.run_id ?? null,
      state,
      measured: (run && substitutions[run.run_id]) || null,
      results: mine,
      ...summarize(mine),
    };
  });
}

const SAME_SCORE = 3; // puntos: menos que eso no distingue dos versiones
const SAME_SPEED = 1.05;

/*
  Qué versión compensa: la más rápida de las que aciertan prácticamente lo mismo que la mejor.
  Solo se comparan las preguntas que han contestado todas.
  → null si no hay dos versiones comparables, o { best, other, reason }:
    winsBoth     acierta más (o igual) y va más deprisa que el resto
    fasterSame   acierta casi lo mismo que `other` y va más deprisa
    worthSlower  `other` va más deprisa, pero acierta bastante menos
    betterScore  acierta más que `other` a la misma velocidad
    tie          sin diferencias apreciables; se elige la que menos ocupa
*/
export function bestVersion(rows) {
  const valid = rows.filter((r) => r.state === "done" && !r.measured && r.answered > 0);
  if (valid.length < 2) return null;
  const shared = valid
    .map((r) => new Set(goodResults(r.results).map((x) => x.prompt_id)))
    .reduce((a, b) => new Set([...a].filter((id) => b.has(id))));
  if (!shared.size) return null;
  const scored = valid.map((r) => {
    const { tps, quality } = summarize(r.results.filter((x) => shared.has(x.prompt_id)));
    return { quant: r.quant, run_id: r.run_id, tps, quality };
  });
  if (scored.some((r) => r.tps == null || r.quality == null)) return null;

  const top = Math.max(...scored.map((r) => r.quality));
  const near = scored.filter((r) => r.quality >= top - SAME_SCORE);
  const fastest = Math.max(...near.map((r) => r.tps));
  // Entre las que van igual de rápido, la que menos ocupa.
  const [best] = near
    .filter((r) => r.tps * SAME_SPEED >= fastest)
    .sort((a, b) => (quantBits(a.quant) ?? 0) - (quantBits(b.quant) ?? 0));
  const others = scored.filter((r) => r !== best);
  const quickest = others.reduce((a, b) => (b.tps > a.tps ? b : a));
  const finest = others.reduce((a, b) => (b.quality > a.quality ? b : a));

  const base = { best, prompts: shared.size };
  if (quickest.tps > best.tps * SAME_SPEED) return { ...base, other: quickest, reason: "worthSlower" };
  const faster = best.tps > finest.tps * SAME_SPEED;
  const sharper = best.quality > finest.quality + SAME_SCORE;
  if (faster && best.quality >= finest.quality) return { ...base, other: finest, reason: "winsBoth" };
  if (faster) return { ...base, other: finest, reason: "fasterSame" };
  if (sharper) return { ...base, other: finest, reason: "betterScore" };
  return { ...base, other: finest, reason: "tie" };
}

// --- Fallos ---------------------------------------------------------------------------------
// Qué puede hacer la persona ante un motivo de fallo: engines | serve | quality | key | null
export function failureHelp(error) {
  const text = String(error || "");
  if (/Serve tab is serving|model is being served/i.test(text)) return "serve";
  if (/quantization measurement is running/i.test(text)) return "quality";
  if (/Docker not available|is not installed|binary/i.test(text)) return "engines";
  if (/\b401\b|\b403\b|unauthori[sz]ed|api key/i.test(text)) return "key";
  return null;
}
