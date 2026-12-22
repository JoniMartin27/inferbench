// Lógica pura de Benchmark, Historial, conexión y errores.
import test from "node:test";
import assert from "node:assert/strict";

import { INITIAL_HEALTH, nextHealth, pollDelay } from "./backendHealth.js";
import {
  COMPRESSION_KV,
  buildGenerateBody,
  buildRunBody,
  buildSweepBase,
  formFromBody,
  isContextValid,
  localModelId,
} from "./benchmarkConfig.js";
import { detailText, httpStatus, humanizeError } from "./errors.js";
import { addResult, afterStreamLoss, dropRun, runToRecover, sweepRunsToLoad } from "./liveRun.js";
import {
  RUN_STATUSES,
  average,
  compareRows,
  compareSeries,
  fmt,
  peak,
  statusLabel,
  statusTone,
} from "./runs.js";
import { en } from "../i18n/en.js";
import { es } from "../i18n/es.js";

const translator = (dict) => (key, vars = {}) => {
  const hit = key.split(".").reduce((o, k) => o?.[k], dict);
  return hit === undefined ? key : hit.replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? "");
};
const tEs = translator(es);

const FORM = {
  engine: "llamacpp",
  isApi: false,
  model: "qwen",
  apiModel: "",
  localModel: null,
  quant: "Q4_K_M",
  prompts: ["chat"],
  keepAlive: true,
  apiKey: "",
  compression: "extreme",
  customCtx: "8192",
  dflash: false,
  judgeMode: "self",
  judgeApi: {},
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

test("el barrido lleva las mismas opciones que un run suelto", () => {
  const run = buildRunBody(FORM);
  const sweep = buildSweepBase(FORM);
  assert.deepEqual(sweep.engine_opts, run.engine_opts);
  assert.deepEqual(sweep.judge, { mode: "self" });
  assert.equal(sweep.engine_opts.nkvo, true);
  assert.equal(sweep.engine_opts.contextLen, 8192);
  assert.equal(sweep.keep_alive, false);
});

test("a una API no se le mandan opciones de motor ni cuantización", () => {
  const body = buildRunBody({ ...FORM, engine: "openai", isApi: true, apiModel: " gpt-x " });
  assert.equal(body.model, "gpt-x");
  assert.deepEqual(body.engine_opts, {});
  assert.equal(body.quant, "");
  assert.equal(body.auto, false);
  assert.equal(body.local_path, null);
});

test("dos GGUF de la misma arquitectura no comparten id", () => {
  const a = { architecture: "qwen2", filename: "Qwen2-A.Q4_K_M.gguf", path: "C:\\m\\Qwen2-A.Q4_K_M.gguf" };
  assert.equal(localModelId(a), "Qwen2-A.Q4_K_M");
  assert.notEqual(localModelId(a), localModelId({ ...a, filename: "Qwen2-B.gguf" }));
  assert.equal(localModelId({ path: "C:\\m\\x.GGUF" }), "x");
  assert.equal(buildRunBody({ ...FORM, localModel: a }).model, "Qwen2-A.Q4_K_M");
});

test("el formulario se reconstruye con la configuración del run en marcha", () => {
  const f = formFromBody(buildRunBody(FORM));
  assert.equal(f.model, "qwen");
  assert.equal(f.compression, "extreme");
  assert.equal(f.customCtx, "8192");
  assert.equal(f.judgeMode, "self");
  assert.equal(f.keepAlive, true);
  for (const compression of Object.keys(COMPRESSION_KV)) {
    assert.equal(formFromBody(buildRunBody({ ...FORM, compression })).compression, compression);
  }
  const local = formFromBody(buildRunBody({ ...FORM, localModel: { path: "C:\\m\\x.gguf" } }));
  assert.equal(local.localModel.filename, "x.gguf");
  assert.equal(formFromBody({ engine: "openai", model: "m" }, { isApi: true }).apiModel, "m");
  // `/active` no trae las opciones: no se inventan.
  assert.equal("compression" in formFromBody({ engine: "llamacpp", model: "m" }), false);
});

test("rango del contexto", () => {
  for (const v of ["", "256", "131072", 4096]) assert.equal(isContextValid(v), true, String(v));
  for (const v of ["255", "131073", "10.5", "-1", "abc"]) assert.equal(isContextValid(v), false, v);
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

// --- Run en marcha ------------------------------------------------------------------------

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

test("un corte del stream no da el run por perdido", () => {
  assert.equal(afterStreamLoss("a", null), "retry");
  assert.equal(afterStreamLoss("a", { runs: [{ run_id: "a" }] }), "resume");
  assert.equal(afterStreamLoss("a", { runs: [{ run_id: "b" }] }), "finished");
});

test("los runs de un barrido no se recuperan sueltos", () => {
  const runs = [{ run_id: "a" }];
  assert.equal(runToRecover({ runs, sweep: null }).run_id, "a");
  assert.equal(runToRecover({ runs, sweep: { completed: false } }), null);
  assert.equal(runToRecover({ runs: [], sweep: null }), null);
});

test("se cargan los runs del barrido que terminaron sin verlos", () => {
  const sweep = { current: "c", runs: [{ run_id: "a" }, { run_id: "b" }, { run_id: "c" }] };
  assert.deepEqual(sweepRunsToLoad(sweep, new Set(["a"])).map((r) => r.run_id), ["b"]);
});

// --- Historial ----------------------------------------------------------------------------

test("los cinco estados tienen texto y color propios; el resto cae a desconocido", () => {
  assert.deepEqual([...RUN_STATUSES].sort(), ["cancelled", "done", "error", "interrupted", "running"]);
  assert.equal(new Set(RUN_STATUSES.map(statusTone)).size, 5);
  for (const dict of [en, es]) {
    const t = translator(dict);
    for (const s of [...RUN_STATUSES, "raro"]) assert.ok(!statusLabel(s, t).includes("runStatus"));
  }
  assert.equal(statusLabel("raro", tEs), "desconocido");
});

test("sin ningún resultado bueno la media no es 0", () => {
  const malos = [{ tps: 0, error: "x" }];
  assert.equal(average(malos, "tps"), null);
  assert.equal(peak([], "vram_gb"), null);
  assert.equal(fmt(null), "—");
  assert.equal(average([{ tps: 10 }, { tps: 20 }, { tps: 0, error: "x" }], "tps"), 15);
  assert.equal(fmt(15, 1, " u"), "15.0 u");
});

test("Comparar: dos runs del mismo modelo y cuantización son dos series", () => {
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
  const iguales = compareSeries([data[0], { ...data[0], run: run("cccccccc3", "f16") }]);
  assert.deepEqual(iguales.map((x) => x.key), ["aaaaaaaa1", "cccccccc3"]);
  assert.deepEqual(compareRows(data, ["chat", "code"], "tps"), [
    { prompt: "chat", aaaaaaaa1: 10, bbbbbbbb2: null },
    { prompt: "code", aaaaaaaa1: null, bbbbbbbb2: null },
  ]);
});

// --- Errores ------------------------------------------------------------------------------

test("un 422 enseña los mensajes, no el JSON", () => {
  const body = JSON.stringify({
    detail: [{ loc: ["body"], msg: "Value error, contextLen fuera de rango" }, { msg: "otro" }],
  });
  assert.equal(detailText(body), "contextLen fuera de rango · otro");
  assert.equal(humanizeError(new Error(`HTTP 422 /x: ${body}`), tEs), "contextLen fuera de rango · otro");
});

test("los errores salen en el idioma de la UI", () => {
  const ocupado = new Error('HTTP 409 /x: {"detail":"A benchmark is running. Stop it or wait."}');
  assert.equal(humanizeError(ocupado, tEs), es.errors.benchmarkRunning);
  assert.equal(humanizeError(ocupado, translator(en)), en.errors.benchmarkRunning);
  assert.equal(humanizeError(new TypeError("Failed to fetch"), translator(en)), en.errors.offline);
  assert.equal(humanizeError(new Error("HTTP 500 /x: "), tEs, "alternativa"), "alternativa");
  assert.equal(humanizeError(new Error("HTTP 500 /x: "), tEs), es.errors.internal);
  assert.equal(httpStatus(new TypeError("Failed to fetch")), null);
  assert.equal(httpStatus(new Error("HTTP 404 /x: ")), 404);
});
