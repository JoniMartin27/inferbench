// Lo que «En curso» cuenta de una prueba: en qué paso va, cómo va cada versión y qué conclusión
// sale al terminar. Puro, para probarlo con `node --test`.
import { clearlyBetter, fairStats, winner } from "./compareRuns.js";
import { ENGINES, isCloud, quantBits } from "./domain.js";
import { STEPS } from "./liveRun.js";
import { cleanResult } from "./runSummary.js";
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

/*
  Qué versión compensa: la más ligera de las que aciertan prácticamente lo mismo que la mejor,
  salvo que otra de ellas vaya claramente más deprisa. Las medias y qué es «claramente» salen de
  lib/compareRuns.js, como en la comparación completa. Las versiones a medias o sustituidas no
  cuentan: `run_ids` son las que sí, y con esas hay que abrir la comparación para que diga lo mismo.
  → null si no hay dos versiones comparables, o { best, other, reason, prompts, run_ids }:
    winsBoth     acierta tanto o más que `other` y va más deprisa
    fasterSame   acierta casi lo mismo que `other` y va más deprisa
    worthSlower  `other` va más deprisa, pero acierta bastante menos
    betterScore  acierta más que `other`, sin diferencia clara de velocidad
    tie          sin diferencia clara con `other` en nada; se elige la que menos ocupa
*/
export function bestVersion(rows) {
  const valid = rows.filter((r) => r.state === "done" && !r.measured && r.answered > 0);
  if (valid.length < 2) return null;
  const { shared, stats } = fairStats(
    valid.map((r) => ({ id: r.run_id, answered: r.answered, items: r.results.map((x) => cleanResult(x, false)) })),
  );
  const scored = valid.map((r) => ({ quant: r.quant, run_id: r.run_id, ...stats[r.run_id] }));
  if (scored.some((r) => r.speed == null || r.score == null)) return null;

  const lead = winner("speed", stats);
  const leaders = [lead.id, ...lead.tied];
  // Con tres versiones, una muy irregular puede empatar con todas. La comparación diría que no hay
  // diferencia clara, así que aquí tampoco se llama más lenta a una de las que van en cabeza.
  const faster = (a, b) => clearlyBetter("speed", a, b) && !leaders.includes(b.run_id);
  const finest = (list) => list.reduce((a, b) => (b.score > a.score ? b : a));

  const top = finest(scored).score;
  const near = scored.filter((r) => top - r.score <= SAME_SCORE);
  const [best, ...ties] = near
    .filter((r) => !near.some((o) => faster(o, r)))
    .sort((a, b) => (quantBits(a.quant) ?? 0) - (quantBits(b.quant) ?? 0));
  const verdict = (reason, other) => ({
    best,
    other,
    reason,
    prompts: shared.length,
    run_ids: valid.map((r) => r.run_id),
  });

  if (!leaders.includes(best.run_id)) return verdict("worthSlower", scored.find((r) => r.run_id === lead.id));
  const other = finest(scored.filter((r) => r !== best));
  if (faster(best, other)) return verdict(best.score >= other.score ? "winsBoth" : "fasterSame", other);
  if (!near.includes(other)) return verdict("betterScore", other);
  // Entre las empatadas, que ocupan lo mismo o más: otra podría ser más ligera y más lenta.
  return verdict("tie", ties.length ? finest(ties) : other);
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
