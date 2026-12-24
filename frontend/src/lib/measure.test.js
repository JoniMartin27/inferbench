// Decisiones del apartado Medir: qué se propone, qué se envía y qué conclusión se saca.
import test from "node:test";
import assert from "node:assert/strict";

import {
  EMPTY_MEASURE,
  applyParams,
  blockers,
  changeEngine,
  defaultComparison,
  downloadGb,
  engineState,
  updatesEngine,
  isOnDisk,
  launchPlan,
  pickModel,
  recommendedQuant,
  repeatForm,
  resolveForm,
  shortVersionList,
  sortVersions,
} from "./measureForm.js";
import {
  bestVersion,
  failureHelp,
  speedLevel,
  stepStates,
  stepsFor,
  summarize,
  versionRows,
} from "./measureSummary.js";
import {
  EMPTY_LOSS_OPTIONS,
  LOSS_OPTIONS,
  catalogIdOf,
  highlightedName,
  lastMinutes,
  lightestSafe,
  lossBody,
  lossModels,
  lossOptionInvalid,
  versionSizeGb,
} from "./compressionLoss.js";
import { fairStats, winner } from "./compareRuns.js";
import { quantBits } from "./domain.js";
import { formatSpeeds } from "./format.js";
import { INITIAL_PROGRESS, reduceProgress } from "./liveRun.js";
import { summarizeRun } from "./runSummary.js";

const QUANTS = [
  { quant: "Q8_0", status: "partial", size_gb: 8 },
  { quant: "Q5_K_M", status: "ok", size_gb: 5 },
  { quant: "Q4_K_M", status: "ok", size_gb: 4 },
  { quant: "Q2_K", status: "ok", size_gb: 2 },
  { quant: "IQ1_S", status: "nofile", size_gb: 1 },
];
const MODEL = {
  id: "llama",
  tags: ["chat"],
  modality: "text",
  hf_gguf: { repo: "org/Llama-GGUF", file_template: "Llama-{quant}.gguf" },
  ollama_tag: null,
};
const FORM = { ...EMPTY_MEASURE, model: "llama", prompts: ["chat"] };

// --- Versión propuesta -----------------------------------------------------------------------

test("se propone la del optimizador si se puede usar; si no, la que mejor va", () => {
  assert.equal(recommendedQuant(QUANTS, "Q8_0"), "Q8_0");
  assert.equal(recommendedQuant(QUANTS, "q5_k_m"), "Q5_K_M");
  assert.equal(recommendedQuant(QUANTS, "IQ1_S"), "Q5_K_M"); // no publicada
  assert.equal(recommendedQuant(QUANTS, null), "Q5_K_M"); // fluida y sin bajar del mínimo
  assert.equal(recommendedQuant([QUANTS[3], QUANTS[4]], null), "Q2_K"); // no hay otra
  assert.equal(recommendedQuant([QUANTS[4]], null), null);
  assert.equal(recommendedQuant(undefined, "Q6_K"), "Q6_K"); // aún sin calcular
});

test("la versión elegida a mano manda mientras exista para ese modelo", () => {
  const picked = { ...FORM, quant: "Q2_K", quantPicked: true };
  assert.equal(resolveForm(picked, { quants: QUANTS, optimal: "Q8_0" }).quant, "Q2_K");
  assert.equal(resolveForm({ ...picked, quant: "IQ1_S" }, { quants: QUANTS, optimal: "Q8_0" }).quant, "Q8_0");
  assert.equal(resolveForm({ ...picked, quantPicked: false }, { quants: QUANTS, optimal: "Q8_0" }).quant, "Q8_0");
});

test("lista corta: recomendada, vecinas y la elegida; la completa empieza por la recomendada", () => {
  const names = (rows) => rows.map((r) => r.quant);
  assert.deepEqual(names(shortVersionList(QUANTS, "Q8_0", "Q8_0")), ["Q8_0", "Q5_K_M"]);
  assert.deepEqual(names(shortVersionList(QUANTS, "Q8_0", "Q2_K")), ["Q8_0", "Q5_K_M", "Q2_K"]);
  assert.deepEqual(names(sortVersions(QUANTS, "Q4_K_M")), ["Q4_K_M", "Q8_0", "Q5_K_M", "Q2_K", "IQ1_S"]);
  assert.deepEqual(defaultComparison(QUANTS, "Q8_0"), ["Q8_0", "Q4_K_M"]);
  assert.deepEqual(defaultComparison(QUANTS, "Q4_K_M"), ["Q5_K_M", "Q4_K_M"]);
  assert.deepEqual(defaultComparison(QUANTS.slice(2), "Q4_K_M"), ["Q4_K_M", "Q2_K"]);
});

// --- Lo que se envía --------------------------------------------------------------------------

test("lo que no vale se aparta al enviar, sin borrarlo del formulario", () => {
  const form = { ...FORM, prompts: ["chat", "vision-scene"], compare: true, compareQuants: ["IQ1_S", "Q2_K", "Q8_0"] };
  const out = resolveForm(form, { model: MODEL, quants: QUANTS, optimal: "Q8_0" });
  assert.deepEqual(out.prompts, ["chat"]);
  assert.deepEqual(out.compareQuants, ["Q8_0", "Q2_K"]);
  assert.deepEqual(form.prompts, ["chat", "vision-scene"]);
  const vision = { ...MODEL, tags: ["vision"] };
  assert.deepEqual(resolveForm(form, { model: vision, quants: QUANTS }).prompts, ["chat", "vision-scene"]);
  // Sin modelo aún no se sabe: contar menos de lo marcado parecería un fallo.
  assert.deepEqual(resolveForm({ ...form, model: null }).prompts, ["chat", "vision-scene"]);
});

test("creatividad y top_p se envían como números; vacíos, con su valor de fábrica", () => {
  const out = resolveForm({ ...FORM, sampling: { temperature: "0", top_p: "" } }, {});
  assert.deepEqual(out.sampling, { temperature: 0, top_p: 0.95 });
});

test("Ollama no apunta una versión que no controla", () => {
  assert.equal(launchPlan(resolveForm({ ...FORM, engine: "ollama" }, {})).body.quant, "");
});

test("un fichero local completa lo que se sabe de él al encontrarlo", () => {
  const form = applyParams(EMPTY_MEASURE, { local: "C:\\m\\Foo-Q6_K.gguf" });
  assert.equal(form.local.filename, "Foo-Q6_K.gguf");
  const out = resolveForm(form, { localFile: { path: form.local.path, filename: "Foo-Q6_K.gguf", quant: "Q6_K", mmproj: "x" } });
  const { body, quants } = launchPlan({ ...out, prompts: ["vision-scene"] });
  assert.equal(quants, null);
  assert.deepEqual([body.quant, body.model, body.local_path], ["Q6_K", "Foo-Q6_K", "C:\\m\\Foo-Q6_K.gguf"]);
});

test("comparar envía la base y las versiones; con un fichero local no se compara", () => {
  const form = { ...FORM, compare: true, compareQuants: ["Q8_0", "Q4_K_M"], keepAlive: true };
  const plan = launchPlan(resolveForm(form, { model: MODEL, quants: QUANTS }));
  assert.deepEqual(plan.quants, ["Q8_0", "Q4_K_M"]);
  assert.equal(plan.body.keep_alive, false);
  assert.equal(launchPlan(resolveForm(pickModel(form, { local: { path: "a.gguf" } }), {})).quants, null);
});

// --- Cambios y parámetros -----------------------------------------------------------------------

test("cada motor recuerda el modelo que se escribió en él", () => {
  let form = { ...changeEngine(FORM, "openai"), customModel: "gpt" };
  form = changeEngine(form, "anthropic");
  assert.equal(form.customModel, "");
  assert.equal(changeEngine(form, "openai").customModel, "gpt");
  assert.equal(changeEngine(form, "llamacpp").model, "llama");
});

test("los parámetros de la dirección se aplican sobre lo que hubiera", () => {
  const draft = { ...FORM, engine: "openai", quant: "Q2_K", quantPicked: true, notes: "mía" };
  const form = applyParams(draft, { model: "qwen" });
  assert.deepEqual([form.engine, form.model, form.quantPicked, form.notes], ["llamacpp", "qwen", false, "mía"]);
  const exact = applyParams(draft, { model: "qwen", quant: "Q6_K", engine: "vllm", compression: "extreme" });
  assert.deepEqual([exact.engine, exact.quant, exact.quantPicked, exact.compression], ["vllm", "Q6_K", true, "extreme"]);
  assert.equal(applyParams(draft, { engine: "stablediffusion" }).engine, "openai"); // no mide
  assert.equal(applyParams(draft, { compression: "loquesea" }).compression, "balanced");
  const sweep = applyParams(FORM, { versions: "Q8_0,Q4_K_M" });
  assert.deepEqual([sweep.compare, sweep.compareQuants], [true, ["Q8_0", "Q4_K_M"]]);
});

test("repetir recupera la versión medida, y la etiqueta escrita en Ollama", () => {
  const form = repeatForm({ engine: "llamacpp", model: "llama", quant: "Q2_K", prompts: ["chat", "ya-no-existe"] });
  assert.deepEqual([form.quant, form.quantPicked, form.prompts], ["Q2_K", true, ["chat"]]);
  const tag = repeatForm({ engine: "ollama", model: "phi:latest", prompts: ["chat"] }, { catalog: [MODEL] });
  assert.deepEqual([tag.model, tag.customModel], [null, "phi:latest"]);
});

// --- Motor, descarga y bloqueos -------------------------------------------------------------------

const engine = (id, runtimes) => ({ meta: { id }, runtimes });
const native = (ready, extra) => ({ runtime: "native", ready, ...extra });
const docker = (ready, detail_key) => ({ runtime: "docker", ready, detail_key });

test("llama.cpp se instala solo; Ollama y Docker, no", () => {
  assert.equal(engineState(engine("llamacpp", [native(false)])).state, "installs");
  // Que haya Docker no sirve para medir con Ollama: se usa el programa instalado.
  assert.equal(engineState(engine("ollama", [native(false), docker(true)])).state, "missing");
  assert.equal(engineState(engine("vllm", [docker(false, "startDockerDesktop")])).state, "dockerOff");
  assert.equal(engineState(engine("vllm", [docker(false, null)])).state, "dockerMissing");
  assert.equal(engineState(engine("openai", [])).state, "cloud");
});

test("se avisa de que el motor se actualiza solo si el modelo lo pide", () => {
  const llama = (build, ready = true) => ({ ...engine("llamacpp", [native(ready)]), build });
  assert.equal(updatesEngine(llama(9090), { min_llamacpp: 9222 }), true);
  assert.equal(updatesEngine(llama(9222), { min_llamacpp: 9222 }), false);
  assert.equal(updatesEngine(llama(9090), {}), false);
  assert.equal(updatesEngine(llama(null), { min_llamacpp: 9222 }), false); // versión desconocida: no se toca
  assert.equal(updatesEngine(llama(9090, false), { min_llamacpp: 9222 }), false); // eso ya es instalar
  assert.equal(updatesEngine(undefined, { min_llamacpp: 9222 }), false);
});

test("lo que ya está en disco no se cuenta como descarga", () => {
  const files = [{ filename: "Llama-Q4_K_M.gguf", path: "C:\\x\\org__Llama-GGUF\\Llama-Q4_K_M.gguf" }];
  assert.equal(isOnDisk(MODEL, "Q4_K_M", files), true);
  assert.equal(isOnDisk(MODEL, "Q8_0", files), false);
  // En otra carpeta InferBench no lo usa: volvería a bajarlo.
  assert.equal(isOnDisk(MODEL, "Q4_K_M", [{ ...files[0], path: "D:\\lmstudio\\Llama-Q4_K_M.gguf" }]), false);
  assert.equal(downloadGb(MODEL, ["Q4_K_M", "Q8_0"], QUANTS, files), 8);
  assert.equal(downloadGb(MODEL, ["Q4_K_M"], QUANTS, files), 0);
  assert.equal(downloadGb(MODEL, ["Q8_0"], QUANTS, undefined), null);
});

test("la clave escrita para una prueba solo va en esa petición, y solo a la nube", () => {
  const cloud = resolveForm({ ...FORM, engine: "openai", customModel: "gpt" });
  assert.equal(launchPlan(cloud, " sk-1 ").body.api_key, "sk-1");
  assert.equal("api_key" in launchPlan(cloud, "").body, false);
  assert.equal("api_key" in launchPlan(resolveForm(FORM, { model: MODEL, quants: QUANTS }), "sk-1").body, false);
});

test("el contexto de la dirección llega a las opciones del motor", () => {
  assert.equal(applyParams(EMPTY_MEASURE, { model: "m", context: "8192" }).options.contextLen, 8192);
  assert.deepEqual(applyParams(EMPTY_MEASURE, { model: "m", context: "x" }).options, {});
});

test("una medida a 0 es que no se pudo tomar: no baja la media", () => {
  const mean = summarize([result("a", "chat", 86, 0), result("a", "code", 0, 100)]);
  assert.equal(mean.tps, 86);
  assert.equal(mean.quality, 50);
  assert.equal(summarize([result("a", "chat", 0, 50)]).tps, null);
});

test("motivos para no poder empezar", () => {
  const ready = engine("llamacpp", [native(true)]);
  const check = (form, ctx = {}) => {
    const model = "model" in ctx ? ctx.model : MODEL;
    const resolved = resolveForm(form, { model, quants: ctx.quants });
    return blockers(form, { engine: ready, model, ...ctx, resolved });
  };
  assert.deepEqual(check(FORM, { quants: QUANTS }), []);
  assert.deepEqual(check({ ...FORM, model: null, prompts: [] }, { model: undefined }), ["model", "prompts"]);
  assert.deepEqual(check(FORM, { busy: true, serveActive: true, measuringLoss: true }), ["running", "quality", "serve"]);
  assert.deepEqual(check(FORM, { quants: [QUANTS[4]] }), ["noFit"]);
  assert.deepEqual(check(FORM, { checking: true }), ["checking"]);
  assert.deepEqual(check(FORM, { model: undefined, unknownModel: true }), ["unknownModel"]);
  assert.deepEqual(check({ ...FORM, sampling: { temperature: "3", top_p: "" } }), ["sampling"]);
  assert.deepEqual(check({ ...FORM, engine: "ollama" }, { engine: engine("ollama", [native(true)]) }), ["source"]);
  assert.deepEqual(check({ ...FORM, engine: "ollama" }, { engine: engine("ollama", [native(false)]), model: { ...MODEL, ollama_tag: "l:1b" } }), ["engine"]);
  const cloud = { ...FORM, engine: "openai", customModel: "gpt" };
  assert.deepEqual(check(cloud, { engine: engine("openai", []), keys: { openai: false }, serveActive: true }), ["key"]);
  assert.deepEqual(check(cloud, { engine: engine("openai", []), keys: { openai: false }, typedKey: "sk" }), []);
  assert.deepEqual(check(cloud, { engine: engine("openai", []), keys: undefined }), []);
  assert.deepEqual(check({ ...cloud, customModel: "" }, { engine: engine("openai", []) }), ["cloudModel"]);
  assert.deepEqual(check(FORM, { model: { ...MODEL, modality: "image" } }), ["imageModel"]);
});

// --- En curso -------------------------------------------------------------------------------------

test("los pasos avanzan sin volver atrás, y cada motor enseña los suyos", () => {
  const steps = stepsFor({ engine: "llamacpp" });
  const current = (p) => stepStates(p, steps).find((s) => s.state === "current")?.id;
  let p = INITIAL_PROGRESS;
  assert.equal(current(p), undefined);
  p = reduceProgress(p, { type: "start", total: 2 });
  assert.equal(current(p), "install");
  p = reduceProgress(p, { type: "model.download", phase: "model.download", pct: 3 });
  assert.equal(current(p), "download");
  p = reduceProgress(p, { type: "engine.start" });
  assert.equal(current(p), "start");
  p = reduceProgress(p, { type: "phase", phase: "load", prompt: "chat" });
  assert.deepEqual(stepStates(p, steps).map((s) => s.state), ["done", "done", "done", "current"]);
  assert.deepEqual(stepsFor({ engine: "llamacpp", local_path: "a.gguf" }), ["install", "start", "measure"]);
  assert.deepEqual(stepsFor({ engine: "openai" }), ["measure"]);
});

const result = (run_id, prompt_id, tps, quality, error = "") => ({ run_id, prompt_id, tps, quality, error, ttft_ms: 10 });
const RUNS = [{ run_id: "a", quant: "Q8_0" }, { run_id: "b", quant: "Q4_K_M" }];
const rowsOf = (results, extra = {}) =>
  versionRows({
    queue: ["Q8_0", "Q4_K_M"],
    runs: RUNS,
    current: null,
    results,
    failures: [],
    substitutions: {},
    total: 1,
    cancelled: false,
    finished: true,
    ...extra,
  });

test("estado de cada versión de una comparación", () => {
  const states = (extra) => rowsOf([result("a", "chat", 10, 80)], extra).map((r) => r.state);
  assert.deepEqual(states({ runs: [RUNS[0]], finished: false }), ["done", "pending"]);
  assert.deepEqual(states({ current: "b", finished: false }), ["done", "running"]);
  assert.deepEqual(states({ failures: [{ run_id: "b", error: "x" }] }), ["done", "error"]);
  assert.deepEqual(states({ cancelled: true }), ["done", "cancelled"]);
  assert.deepEqual(states({ runs: [RUNS[0]], cancelled: true }), ["done", "cancelled"]);
});

test("qué versión compensa sale de los datos, y sin datos no se dice nada", () => {
  const verdict = (a, b, extra) => {
    const out = bestVersion(rowsOf([result("a", "chat", ...a), result("b", "chat", ...b)], extra));
    return out && [out.best.quant, out.reason];
  };
  assert.deepEqual(verdict([50, 80], [90, 78]), ["Q4_K_M", "fasterSame"]);
  assert.deepEqual(verdict([50, 80], [90, 90]), ["Q4_K_M", "winsBoth"]);
  assert.deepEqual(verdict([50, 80], [90, 40]), ["Q8_0", "worthSlower"]);
  assert.deepEqual(verdict([90, 80], [90, 40]), ["Q8_0", "betterScore"]);
  assert.deepEqual(verdict([90, 80], [90, 80]), ["Q4_K_M", "tie"]);
  assert.equal(verdict([50, 80], [0, 0, "boom"]), null);
  assert.equal(verdict([50, 80], [90, 78], { substitutions: { b: "Q8_0" } }), null);
});

test("solo se comparan las preguntas que han contestado todas", () => {
  const rows = rowsOf([
    result("a", "chat", 50, 100),
    result("a", "code", 50, 0),
    result("b", "chat", 60, 100),
    result("b", "code", 0, 0, "timeout"),
  ]);
  const out = bestVersion(rows);
  assert.equal(out.prompts, 1);
  assert.equal(out.other.score, 100);
});

// versions: { versión: [tok/s, margen, acierto] }, cada una con tres pasadas de una pregunta.
const sweep = (versions) => {
  const queue = Object.keys(versions);
  const results = queue.map((quant) => {
    const [tps, tps_std, quality] = versions[quant];
    return { ...result(quant, "chat", tps, quality), tps_std, n_samples: 3 };
  });
  const rows = versionRows({
    queue, results, runs: queue.map((run_id) => ({ run_id })), current: null, failures: [], substitutions: {}, total: 1, finished: true,
  });
  // Lo que enseña «Ver comparación completa» con las mismas pruebas.
  const summaries = queue.map((id) =>
    summarizeRun({ run: { id, engine: "llamacpp", status: "done", opts_json: "{}" }, results: results.filter((x) => x.run_id === id) }),
  );
  const { stats } = fairStats(summaries);
  return { best: bestVersion(rows), speed: winner("speed", stats), score: winner("score", stats) };
};
const said = ({ best }) => [best.best.quant, best.other.quant, best.reason];

test("si la diferencia de velocidad cabe en el margen, no se llama más rápida a ninguna", () => {
  const noisy = sweep({ Q6_K: [180, 29, 87], Q4_K_M: [205, 42, 70] });
  assert.deepEqual(noisy.speed.tied, ["Q6_K"]);
  assert.deepEqual(said(noisy), ["Q6_K", "Q4_K_M", "betterScore"]);
  // Las mismas medias con poco margen: ahí sí hay una más rápida.
  assert.deepEqual(said(sweep({ Q6_K: [180, 2, 87], Q4_K_M: [205, 3, 70] })), ["Q6_K", "Q4_K_M", "worthSlower"]);
  assert.deepEqual(said(sweep({ Q6_K: [180, 29, 71], Q4_K_M: [205, 42, 70] })), ["Q4_K_M", "Q6_K", "tie"]);
  // Poca diferencia, pero mayor que el margen: la comparación la da por clara.
  assert.deepEqual(said(sweep({ Q6_K: [100, 0.5, 71], Q4_K_M: [103, 0.5, 70] })), ["Q4_K_M", "Q6_K", "fasterSame"]);
});

test("con tres versiones, una muy irregular no cambia lo que dice la comparación", () => {
  // Q2_K empata con las otras dos, que entre ellas sí se distinguen.
  const out = sweep({ Q8_0: [90, 1, 90], Q4_K_M: [100, 1, 90], Q2_K: [105, 30, 20] });
  assert.deepEqual(out.speed.tied, ["Q4_K_M", "Q8_0"]);
  assert.deepEqual(said(out), ["Q4_K_M", "Q8_0", "tie"]);
});

test("la comparación se abre con las pruebas del veredicto, sin las que quedaron a medias", () => {
  const speeds = { Q8_0: [[100, 12], [101, 1], [101, 1]], Q4_K_M: [[110, 12], [111, 1], [111, 1]], Q2_K: [[120, 12]] };
  const queue = Object.keys(speeds);
  const results = queue.flatMap((quant) =>
    speeds[quant].map(([tps, tps_std], i) => ({ ...result(quant, ["chat", "code", "summary"][i], tps, 90), tps_std, n_samples: 3 })),
  );
  const base = { queue, results, runs: queue.map((run_id) => ({ run_id })), current: null, substitutions: {}, total: 3, finished: true };
  const speedOf = (ids) =>
    winner("speed", fairStats(ids.map((id) => summarizeRun({ run: { id, engine: "llamacpp", status: "done", opts_json: "{}" }, results: results.filter((x) => x.run_id === id) }))).stats);
  for (const ending of [{ cancelled: true, failures: [] }, { failures: [{ run_id: "Q2_K", error: "x" }] }]) {
    const out = bestVersion(versionRows({ ...base, ...ending }));
    assert.deepEqual([out.best.quant, out.reason, out.prompts, out.run_ids], ["Q4_K_M", "winsBoth", 3, ["Q8_0", "Q4_K_M"]]);
    assert.deepEqual([speedOf(out.run_ids).id, speedOf(out.run_ids).tied], ["Q4_K_M", []]);
  }
  // Con la que quedó a medias solo hay una pregunta común, y ahí no se distinguen.
  assert.deepEqual(speedOf(queue).tied, ["Q4_K_M", "Q8_0"]);
});

test("cinco puntos de acierto no distinguen dos versiones; más, sí, igual que en la comparación", () => {
  // 64,4 − 59,4 y 5,1 − 0,1 no dan 5 exacto en coma flotante: decida lo que decida, las dos lo mismo.
  for (const [a, b] of [[64.4, 59.4], [65.4, 60.4], [5.1, 0.1], [90, 85], [90, 86], [90, 84]]) {
    const { best, score } = sweep({ Q8_0: [100, 5, a], Q4_K_M: [100, 5, b] });
    assert.equal(best.reason, score.tied.length ? "tie" : "betterScore", `${a} ${b}`);
  }
  for (const near of [86, 85]) assert.deepEqual(said(sweep({ Q8_0: [100, 5, 90], Q4_K_M: [100, 5, near] })), ["Q4_K_M", "Q8_0", "tie"]);
  assert.deepEqual(said(sweep({ Q8_0: [100, 5, 90], Q4_K_M: [100, 5, 84] })), ["Q8_0", "Q4_K_M", "betterScore"]);
});

test("dos velocidades distintas no se enseñan iguales", () => {
  assert.deepEqual(formatSpeeds(205, 180, "es"), ["205 tok/s", "180 tok/s"]);
  assert.deepEqual(formatSpeeds(120.4, 120.1, "es"), ["120,4 tok/s", "120,1 tok/s"]);
  assert.deepEqual(formatSpeeds(8.12, 8.14, "en"), ["8.12 tok/s", "8.14 tok/s"]);
});

test("Medir nunca contradice a la comparación completa", () => {
  const options = [80, 100, 104, 130].flatMap((tps) => [1, 15, 40].flatMap((std) => [40, 86, 90].map((q) => [tps, std, q])));
  const seen = new Set();
  for (const a of options)
    for (const b of options)
      for (const c of [null, [80, 1, 90], [110, 1, 40], [110, 40, 89], [130, 15, 90]]) {
        const { best: out, speed, score } = sweep(c ? { Q8_0: a, Q4_K_M: b, Q2_K: c } : { Q8_0: a, Q4_K_M: b });
        const { best, other, reason } = out;
        const fastest = [speed.id, ...speed.tied];
        const finest = [score.id, ...score.tied];
        const context = JSON.stringify({ a, b, c, best: best.quant, other: other.quant, reason });
        seen.add(reason);
        if (reason === "worthSlower") assert.ok(other.run_id === speed.id && !fastest.includes(best.run_id) && !finest.includes(other.run_id), context);
        if (["winsBoth", "fasterSame"].includes(reason)) assert.ok(best.speed > other.speed && !fastest.includes(other.run_id), context);
        // Solo se recomienda una de las que la comparación no da por peores en acierto.
        assert.ok(finest.includes(best.run_id), context);
        if (reason === "betterScore") assert.ok(!finest.includes(other.run_id), context);
        if (["fasterSame", "tie"].includes(reason)) assert.ok(finest.includes(other.run_id), context);
        if (reason === "tie") assert.ok(quantBits(best.quant) < quantBits(other.quant), context);
      }
  assert.equal(seen.size, 5);
});

test("velocidad en lenguaje llano y ayuda según el fallo", () => {
  assert.deepEqual([null, 2, 6, 12, 80].map(speedLevel), [null, "slow", "reading", "faster", "instant"]);
  assert.equal(failureHelp("llama.cpp is busy: the Serve tab is serving x"), "serve");
  assert.equal(failureHelp("A quantization measurement is running. Stop it"), "quality");
  assert.equal(failureHelp("Docker not available: x"), "engines");
  assert.equal(failureHelp("HTTP 401: nope"), "key");
  assert.equal(failureHelp("otra cosa"), null);
});

// --- Pérdida por compresión --------------------------------------------------------------------------

const RESULT = {
  modelo: "Llama",
  medidas: [
    { quant: "Q8_0", es_referencia: true, segundos: 60 },
    { quant: "Q6_K", same_top_pct: 95, segundos: 40 },
    { quant: "Q4_K_M", same_top_pct: 91, segundos: 40 },
    { quant: "Q2_K", same_top_pct: 70, segundos: 40 },
  ],
};

test("se separan los modelos que se pueden medir de las medidas antiguas", () => {
  const { measurable, archived } = lossModels(
    [{ modelo: "Llama", quants: ["Q6_K", "Q4_K_M"] }, { modelo: "Nuevo", quants: ["Q8_0", "Q4_K_M"] }],
    [RESULT, { modelo: "Viejo", medidas: [] }],
  );
  assert.deepEqual(measurable.map((m) => [m.modelo, !!m.result, m.lost]), [
    ["Llama", true, ["Q8_0", "Q2_K"]],
    ["Nuevo", false, []],
  ]);
  assert.deepEqual(archived.map((r) => r.modelo), ["Viejo"]);
});

test("la más ligera que apenas se nota, y cuánto tardó", () => {
  assert.equal(lightestSafe(RESULT.medidas).quant, "Q4_K_M");
  assert.equal(lightestSafe([RESULT.medidas[0], RESULT.medidas[3]]), null);
  assert.equal(lastMinutes(RESULT), 3);
  assert.equal(lastMinutes(null), null);
});

test("opciones de la medida: vacío no se envía y se rechaza lo imposible", () => {
  assert.deepEqual(lossBody("Llama", EMPTY_LOSS_OPTIONS), { modelo: "Llama" });
  assert.deepEqual(lossBody("Llama", { chunks: "20", ctx: "", ngl: "0" }), { modelo: "Llama", chunks: 20, ngl: 0 });
  const [chunks] = LOSS_OPTIONS;
  assert.deepEqual(["", "20", "0", "1.5"].map((v) => lossOptionInvalid(chunks, v)), [false, false, true, true]);
});

test("el modelo del catálogo y el fichero en disco se reconocen entre sí", () => {
  assert.equal(highlightedName("llama", [MODEL]), "Llama");
  assert.equal(highlightedName("Otro", [MODEL]), "Otro");
  assert.equal(catalogIdOf("Llama", [MODEL]), "llama");
  assert.equal(versionSizeGb("Llama", "Q4_K_M", [{ filename: "Llama-Q4_K_M.gguf", size_gb: 4 }]), 4);
  assert.equal(versionSizeGb("Llama", "Q8_0", []), null);
});
