// Lógica pura de Medir, Resultados, conexión y errores.
import test from "node:test";
import assert from "node:assert/strict";

import { INITIAL_HEALTH, nextHealth, pollDelay } from "./backendHealth.js";
import {
  COMPRESSION_KV,
  EMPTY_FORM,
  buildGenerateBody,
  buildRunBody,
  buildSweepBase,
  canCompareVersions,
  canSee,
  formFromBody,
  localModelId,
  missing,
  sweepIdOf,
} from "./benchmarkConfig.js";
import { hasOptionErrors, optionError, engineOptions, toEngineOpts } from "./engineOptions.js";
import { detailText, httpStatus, humanizeError } from "./errors.js";
import {
  INITIAL_PROGRESS,
  addResult,
  afterStreamLoss,
  dropRun,
  fallbackQuant,
  reduceProgress,
  runToRecover,
  sweepRunsToLoad,
} from "./liveRun.js";
import { average, compareRows, compareSeries, parseRun, peak, promptsWithMixedVersions } from "./runs.js";
import { DICTS } from "../i18n/dicts.js";
import { translate } from "../i18n/translate.js";

const tEs = (key, vars) => translate(DICTS, "es", key, vars);
const tEn = (key, vars) => translate(DICTS, "en", key, vars);

const FORM = {
  ...EMPTY_FORM,
  model: "qwen",
  prompts: ["chat"],
  compression: "extreme",
  options: { contextLen: "8192" },
  keepAlive: true,
  judge: { mode: "self", engine: "openai", model: "" },
};

// --- Conexión -----------------------------------------------------------------------------

test("epoch sube al pasar de no contestar a contestar, y solo entonces", () => {
  const ok = { status: "ok", version: "1" };
  let s = nextHealth(INITIAL_HEALTH, null);
  assert.equal(s.status, "offline");
  assert.equal(s.epoch, 0);
  s = nextHealth(s, ok);
  assert.deepEqual([s.status, s.epoch], ["ok", 1]);
  s = nextHealth(s, ok);
  assert.equal(s.epoch, 1);
});

test("un fallo suelto no da el backend por caído; dos seguidos sí", () => {
  const ok = nextHealth(INITIAL_HEALTH, { status: "ok" });
  const uno = nextHealth(ok, null);
  assert.equal(uno.status, "ok");
  assert.ok(pollDelay(uno) < pollDelay(ok));
  assert.equal(nextHealth(uno, { status: "ok" }).epoch, 1);
  const dos = nextHealth(uno, null);
  assert.equal(dos.status, "offline");
  assert.equal(nextHealth(dos, { status: "ok" }).epoch, 2);
});

// --- Cuerpo de las peticiones -------------------------------------------------------------

test("comparar versiones lleva las mismas opciones que una prueba suelta", () => {
  const run = buildRunBody(FORM);
  const sweep = buildSweepBase(FORM);
  assert.deepEqual(sweep.engine_opts, run.engine_opts);
  assert.equal(sweep.engine_opts.nkvo, true);
  assert.equal(sweep.engine_opts.contextLen, 8192);
  assert.equal(run.keep_alive, true);
  assert.equal(sweep.keep_alive, false);
});

test("a la nube no se le mandan opciones de motor ni versión", () => {
  const body = buildRunBody({ ...FORM, engine: "openai", customModel: " gpt-x " });
  assert.equal(body.model, "gpt-x");
  assert.deepEqual(body.engine_opts, {});
  assert.equal(body.quant, "");
  assert.equal(body.auto, false);
  assert.equal(body.local_path, null);
});

test("la compresión de la conversación solo se manda a llama.cpp", () => {
  // El validador del backend solo admite valores de llama.cpp, y vLLM no los entiende.
  for (const engine of ["vllm", "sglang", "tgi", "ollama"]) {
    const opts = buildRunBody({ ...FORM, engine }).engine_opts;
    assert.equal("kvCacheK" in opts, false, engine);
    assert.equal("nkvo" in opts, false, engine);
  }
});

test("la clave del juez no sale nunca del formulario", () => {
  const body = buildRunBody({
    ...FORM,
    judge: { mode: "api", engine: "openai", model: " gpt-x ", api_key: "secreta" },
  });
  assert.deepEqual(body.judge, { mode: "api", engine: "openai", model: "gpt-x" });
  assert.ok(!JSON.stringify(body).includes("secreta"));
});

test("dos GGUF de la misma arquitectura no comparten nombre", () => {
  const a = { filename: "Qwen2-A.Q4_K_M.gguf", path: "C:\\m\\Qwen2-A.Q4_K_M.gguf", quant: "Q4_K_M" };
  assert.equal(localModelId(a), "Qwen2-A.Q4_K_M");
  assert.notEqual(localModelId(a), localModelId({ ...a, filename: "Qwen2-B.gguf" }));
  assert.equal(localModelId({ path: "C:\\m\\x.GGUF" }), "x");
  const body = buildRunBody({ ...FORM, local: { ...a, quant: "Q8_0" } });
  assert.equal(body.model, "Qwen2-A.Q4_K_M");
  assert.equal(body.quant, "Q8_0"); // la del fichero, no la del formulario
});

test("una prueba guardada se puede repetir con la misma configuración", () => {
  const f = formFromBody(buildRunBody(FORM), { exact: true });
  assert.equal(f.model, "qwen");
  assert.equal(f.compression, "extreme");
  assert.equal(f.options.contextLen, 8192);
  assert.equal(f.judge.mode, "self");
  assert.equal(formFromBody(buildRunBody(FORM)).options.contextLen, undefined);
  for (const compression of Object.keys(COMPRESSION_KV)) {
    assert.equal(formFromBody(buildRunBody({ ...FORM, compression })).compression, compression);
  }
  const local = formFromBody(buildRunBody({ ...FORM, local: { path: "C:\\m\\x.gguf" } }));
  assert.equal(local.local.filename, "x.gguf");
  assert.equal(formFromBody({ engine: "openai", model: "m" }).customModel, "m");
  assert.equal(formFromBody({ engine: "llamacpp", model: "m", notes: "[sweep ab12] hola" }).notes, "hola");
});

test("se dice qué falta para lanzar", () => {
  assert.deepEqual(missing(EMPTY_FORM), ["model"]);
  assert.deepEqual(missing(FORM), []);
  assert.deepEqual(missing({ ...FORM, prompts: [] }), ["prompts"]);
  assert.deepEqual(missing({ ...FORM, compare: true, compareQuants: ["Q4_K_M"] }), ["versions"]);
  assert.deepEqual(missing({ ...FORM, options: { contextLen: "10" } }), ["options"]);
  assert.deepEqual(missing({ ...FORM, engine: "openai", customModel: "  " }), ["model"]);
});

test("solo se comparan versiones donde la versión cambia algo", () => {
  assert.equal(canCompareVersions(FORM), true);
  assert.equal(canCompareVersions({ ...FORM, local: { path: "x.gguf" } }), false);
  assert.equal(canCompareVersions({ ...FORM, engine: "ollama" }), false);
  assert.equal(canCompareVersions({ ...FORM, engine: "openai" }), false);
});

test("las preguntas con imagen exigen un modelo que vea", () => {
  assert.equal(canSee(FORM, { tags: ["chat"] }), false);
  assert.equal(canSee(FORM, { tags: ["vision"] }), true);
  assert.equal(canSee({ ...FORM, local: { path: "x.gguf", mmproj: null } }, { tags: ["vision"] }), false);
  assert.equal(canSee({ ...FORM, local: { path: "x.gguf", mmproj: "p" } }, null), true);
  assert.equal(canSee({ ...FORM, engine: "openai" }, null), true);
});

test("opciones de motor: rangos, automático y dependencias", () => {
  const ctx = engineOptions("llamacpp", "benchmark").find((o) => o.key === "contextLen");
  for (const v of ["", null, "256", "131072", 4096]) assert.equal(optionError(ctx, v), null, String(v));
  for (const v of ["255", "131073", "-1", "abc"]) assert.equal(optionError(ctx, v), "range", v);
  assert.equal(optionError(ctx, "1000.5"), "integer");
  const share = engineOptions("vllm", "benchmark").find((o) => o.key === "gpuMemUtil");
  assert.equal(optionError(share, "0.65"), null);
  assert.equal(hasOptionErrors("llamacpp", "benchmark", { contextLen: "1" }), true);
  assert.deepEqual(toEngineOpts("llamacpp", "benchmark", { flashAttn: false, threads: "", mlock: null }), {
    flashAttn: false,
  });
  // Un método especulativo sin su modelo pequeño no arranca: no se envía.
  assert.deepEqual(toEngineOpts("vllm", "benchmark", { specMethod: "dflash", specNumTokens: "8" }), {});
  assert.deepEqual(toEngineOpts("vllm", "benchmark", { specMethod: "dflash", specDraftModel: "a/b" }), {
    specMethod: "dflash",
    specDraftModel: "a/b",
  });
});

test("la imagen usa los valores del modelo y omite lo que no se sabe", () => {
  const base = { prompt: " gato ", negative: "", seed: "-1" };
  assert.deepEqual(buildGenerateBody({ ...base, steps: "", cfg: "", width: undefined, height: null }), {
    prompt: "gato",
    negative_prompt: "",
    seed: -1,
  });
  const body = buildGenerateBody({ ...base, steps: 1, cfg: 0, width: 512, height: 512 });
  assert.equal(body.steps, 1);
  assert.equal(body.cfg_scale, 0);
  assert.equal(body.width, 512);
});

// --- Prueba en marcha ---------------------------------------------------------------------

test("al reengancharse no se duplican resultados", () => {
  const run = { run_id: "a", quant: "Q4_K_M" };
  let rows = addResult([], run, { prompt_id: "chat", tps: 1 });
  rows = addResult(rows, run, { prompt_id: "chat", tps: 2 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tps, 2);
  assert.equal(rows[0].quant, "Q4_K_M");
  rows = addResult(rows, { run_id: "b", quant: "Q8_0" }, { prompt_id: "chat", tps: 3 });
  assert.deepEqual(dropRun(rows, "a").map((r) => r.run_id), ["b"]);
});

test("un corte del stream no da la prueba por perdida", () => {
  assert.equal(afterStreamLoss("a", null), "retry");
  assert.equal(afterStreamLoss("a", { runs: [{ run_id: "a" }] }), "resume");
  assert.equal(afterStreamLoss("a", { runs: [{ run_id: "b" }] }), "finished");
});

test("las pruebas de un barrido no se recuperan sueltas", () => {
  const runs = [{ run_id: "a" }];
  assert.equal(runToRecover({ runs, sweep: null }).run_id, "a");
  assert.equal(runToRecover({ runs, sweep: { completed: false } }), null);
  assert.equal(runToRecover({ runs: [], sweep: null }), null);
});

test("se cargan las pruebas del barrido que terminaron sin verlas", () => {
  const sweep = { current: "c", runs: [{ run_id: "a" }, { run_id: "b" }, { run_id: "c" }] };
  assert.deepEqual(sweepRunsToLoad(sweep, new Set(["a"])).map((r) => r.run_id), ["b"]);
});

test("el progreso sigue el orden de los eventos y conserva la espera inicial", () => {
  const steps = [];
  let p = INITIAL_PROGRESS;
  for (const evt of [
    { type: "start", total: 2 },
    { type: "engine.install", phase: "download", pct: 10 },
    { type: "model.download", phase: "model.download", pct: 50, size: 100, downloaded: 50 },
    { type: "engine.start" },
    { type: "engine.ready" },
    { type: "phase", phase: "load", prompt: "chat" },
    { type: "phase", phase: "sample", iter: 1, iters: 3 },
    { type: "phase", phase: "ttft", ttft_ms: 40 },
    { type: "tokens", current: 8, target: 128, tps_current: 90 },
  ]) {
    p = reduceProgress(p, evt);
    if (steps.at(-1) !== p.step) steps.push(p.step);
  }
  assert.deepEqual(steps, ["start", "install", "download", "start", "measure"]);
  assert.deepEqual([p.total, p.prompt, p.iter, p.iters, p.ttft, p.tps], [2, "chat", 1, 3, 40, 90]);
});

test("se detecta que se ha medido otra versión distinta de la pedida", () => {
  assert.equal(fallbackQuant({ type: "log", text: "Q8_0 not available; falling back to Q4_K_M" }), "Q4_K_M");
  assert.equal(fallbackQuant({ type: "log", text: "Model ready" }), null);
  assert.equal(fallbackQuant({ type: "tokens" }), null);
});

// --- Resultados ---------------------------------------------------------------------------

test("sin ningún resultado bueno la media no es 0", () => {
  assert.equal(average([{ tps: 0, error: "x" }], "tps"), null);
  assert.equal(peak([], "vram_gb"), null);
  assert.equal(average([{ tps: 10 }, { tps: 20 }, { tps: 0, error: "x" }], "tps"), 15);
});

test("una prueba guardada se abre aunque su JSON esté roto", () => {
  const r = parseRun({ id: "a", engine: "llamacpp", opts_json: "{", hw_json: null, notes: "[sweep ab] n" });
  assert.deepEqual([r.model, r.sweepId, r.notes], ["llamacpp", "ab", "n"]);
  assert.equal(sweepIdOf("sin barrido"), null);
});

test("comparar: dos pruebas del mismo modelo y versión son dos series", () => {
  const run = (id, kv) => ({
    id,
    engine: "llamacpp",
    opts_json: JSON.stringify({ model: "m", quant: "Q4", engine_opts: { kvCacheK: kv, kvCacheV: kv } }),
  });
  const data = [
    { run: run("aaaaaaaa1", "f16"), results: [{ prompt_id: "chat", tps: 10 }] },
    { run: run("bbbbbbbb2", "q8_0"), results: [{ prompt_id: "chat", tps: 0, error: "x" }] },
  ];
  const series = compareSeries(data);
  assert.equal(new Set(series.map((s) => s.key)).size, 2);
  assert.equal(series[0].name, "m · Q4 · KV f16 · aaaaaa");
  assert.deepEqual(compareRows(data, ["chat", "code"], "tps"), [
    { prompt: "chat", aaaaaaaa1: 10, bbbbbbbb2: null },
    { prompt: "code", aaaaaaaa1: null, bbbbbbbb2: null },
  ]);
});

test("se avisa si una pregunta se midió con enunciados distintos", () => {
  const data = [
    { results: [{ prompt_id: "chat", prompt_version: 1 }, { prompt_id: "code", prompt_version: 1 }] },
    { results: [{ prompt_id: "chat", prompt_version: 2 }, { prompt_id: "code", prompt_version: 1 }] },
  ];
  assert.deepEqual(promptsWithMixedVersions(data), ["chat"]);
});

// --- Errores ------------------------------------------------------------------------------

test("un 422 enseña los mensajes, no el JSON", () => {
  const body = JSON.stringify({
    detail: [{ loc: ["body"], msg: "Value error, contextLen fuera de rango" }, { msg: "otro" }],
  });
  assert.equal(detailText(body), "contextLen fuera de rango · otro");
  assert.equal(humanizeError(new Error(`HTTP 422 /x: ${body}`), tEs), "contextLen fuera de rango · otro");
});

test("los errores salen en el idioma de la interfaz", () => {
  const busy = new Error('HTTP 409 /x: {"detail":"A benchmark is running. Stop it or wait."}');
  assert.equal(humanizeError(busy, tEs), DICTS.es.errors.benchmarkRunning);
  assert.equal(humanizeError(busy, tEn), DICTS.en.errors.benchmarkRunning);
  assert.equal(humanizeError(new TypeError("Failed to fetch"), tEn), DICTS.en.errors.offline);
  assert.equal(humanizeError(new Error("HTTP 500 /x: "), tEs, "alternativa"), "alternativa");
  assert.equal(humanizeError(new Error("HTTP 500 /x: "), tEs), DICTS.es.errors.internal);
  const off = new Error(`HTTP 503 /x: {"detail":"Module 'history' is disabled. Enable it in…"}`);
  assert.match(humanizeError(off, tEs), /«Resultados»/);
  // Usar le antepone su propio texto.
  for (const prefix of ["", "Could not serve the model: ", "Could not serve the image model: "]) {
    const slow = `${prefix}Engine not ready after 600.0s (HTTP 503)`;
    assert.equal(humanizeError(slow, tEs), DICTS.es.errors.loadTimeout);
    assert.equal(humanizeError(slow, tEn), DICTS.en.errors.loadTimeout);
  }
  const served = new Error("The Serve tab is serving sd-turbo on the same GPU. Stop it there first.");
  assert.equal(humanizeError(served, tEs), DICTS.es.errors.servedElsewhere);
  assert.equal(httpStatus(busy), 409);
  assert.equal(httpStatus(new TypeError("Failed to fetch")), null);
});
