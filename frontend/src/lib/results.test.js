// Resultados: resumen de una prueba, lista y comparación.
import test from "node:test";
import assert from "node:assert/strict";

import {
  assignSlots,
  chartRows,
  configRows,
  differentHardware,
  fairStats,
  parseIds,
  seriesLabels,
  winner,
} from "./compareRuns.js";
import {
  chunk,
  filterRuns,
  filtersFromParams,
  groupRuns,
  isFiltering,
  paramsFromFilters,
  rangeOf,
  sortGroups,
} from "./resultsList.js";
import {
  failureOf,
  outcomeOf,
  scoreLevel,
  speedLevel,
  summarizeRun,
  scoresByGroup,
  weakSpots,
  withoutSecrets,
} from "./runSummary.js";

const result = (prompt_id, extra = {}) => ({
  prompt_id,
  tps: 50,
  tps_std: 1,
  ttft_ms: 300,
  ttft_std: 5,
  n_samples: 3,
  vram_gb: 5,
  ram_gb: 12,
  quality: 90,
  prompt_version: 2,
  scorer: "checks",
  raw_output: "x",
  error: "",
  ...extra,
});
const failed = (prompt_id, error = "All connection attempts failed") =>
  result(prompt_id, { tps: 0, ttft_ms: 0, quality: 0, vram_gb: 0, n_samples: 0, error });

const detail = (id, results, { opts = {}, ...run } = {}) => ({
  run: {
    id,
    ts: 100,
    engine: "llamacpp",
    status: "done",
    notes: "",
    error: "",
    hw_json: JSON.stringify({ gpus: [{ name: "RTX 3070" }] }),
    opts_json: JSON.stringify({ model: "m", quant: "Q4_K_M", prompts: results.map((r) => r.prompt_id), ...opts }),
    ...run,
  },
  results,
});
const names = { model: (id) => id, engine: (id) => id };

test("los ceros de una pregunta fallida no entran en las medias", () => {
  const s = summarizeRun(detail("a", [result("chat"), failed("code")]));
  assert.equal(s.speed, 50);
  assert.equal(s.score, 90);
  assert.equal(s.vram, 5);
  assert.deepEqual([s.answered, s.total], [1, 2]);
  assert.equal(outcomeOf(s), "partial");
});

test("una prueba «terminada» en la que falló todo se cuenta como tal, sin cifras", () => {
  const s = summarizeRun(detail("a", [failed("chat"), failed("code")]));
  assert.equal(outcomeOf(s), "nothing");
  assert.deepEqual([s.speed, s.score, s.vram, s.ttft], [null, null, null, null]);
});

test("una nota de 0 sí es una medida; una velocidad de 0, no", () => {
  const s = summarizeRun(detail("a", [result("chat", { quality: 0, tps: 0 })]));
  assert.equal(s.score, 0);
  assert.equal(s.speed, null);
  assert.equal(weakSpots(s.items)[0].prompt, "chat");
});

test("el acierto por tema separa lo que la media general mezcla", () => {
  const s = summarizeRun(
    detail("a", [
      result("code-parser", { quality: 100 }),
      result("code-sql", { quality: 80 }),
      result("false-premise", { quality: 10 }),
      failed("logic-grid"), // sin respuesta: no cuenta como un 0
    ]),
  );
  assert.deepEqual(scoresByGroup(s.items), [
    { group: "code", n: 2, score: 90 },
    { group: "trust", n: 1, score: 10 },
  ]);
});

test("los puntos flojos se quedan en los cinco peores", () => {
  const ids = ["logic-grid", "scheduling", "probability", "code-sql", "code-graph", "tool-calling"];
  const s = summarizeRun(detail("a", ids.map((id, i) => result(id, { quality: 40 - i }))));
  const flojos = weakSpots(s.items).map((i) => i.score);
  assert.deepEqual(flojos, [35, 36, 37, 38, 39]);
});

test("con una sola pasada no hay margen", () => {
  assert.equal(summarizeRun(detail("a", [result("chat", { n_samples: 1, tps_std: 0 })])).speedMargin, null);
  assert.equal(summarizeRun(detail("a", [result("chat")])).speedMargin, 1);
});

test("en la nube la memoria del equipo no se enseña", () => {
  assert.equal(summarizeRun(detail("a", [result("chat")], { engine: "openai" })).vram, null);
});

test("interrumpida: el total son las preguntas que se iban a hacer", () => {
  const s = summarizeRun(detail("a", [result("chat")], { status: "interrupted", opts: { prompts: ["chat", "code", "logic"] } }));
  assert.deepEqual([s.answered, s.total, outcomeOf(s)], [1, 3, "interrupted"]);
  const empty = summarizeRun(detail("b", [], { opts_json: "roto", status: "interrupted" }));
  assert.deepEqual([empty.total, empty.model], [0, "llamacpp"]);
});

test("niveles en lenguaje llano", () => {
  assert.deepEqual([null, 2, 6, 12, 80].map(speedLevel), [null, "slower", "reading", "faster", "instant"]);
  assert.deepEqual([null, 10, 60, 80].map(scoreLevel), [null, "low", "medium", "high"]);
});

test("motivos de fallo conocidos", () => {
  assert.equal(failureOf("All connection attempts failed"), "connection");
  assert.equal(failureOf('HTTP 400: request (7008 tokens) exceeds the available context size (2048 tokens)'), "context");
  assert.equal(failureOf('HTTP 401: "message": "You didn\'t provide an API key."'), "auth");
  assert.equal(failureOf("HTTP 400: model 'x' not found"), "model");
  assert.equal(failureOf("cancelado"), "cancelled");
  assert.equal(failureOf("the model spent all its tokens thinking, with no answer"), "thinking");
  assert.equal(failureOf("the model declined to answer"), "refused");
  assert.equal(failureOf("algo raro"), null);
});

test("ninguna clave sale en lo que se exporta", () => {
  const d = detail("a", [], { opts: { judge: { mode: "api", api_key: "sk-secreta" }, api_key: "sk-otra" } });
  const out = JSON.stringify(withoutSecrets(d));
  assert.ok(!out.includes("sk-"));
  assert.ok(out.includes("Q4_K_M"));
});

// --- Lista ------------------------------------------------------------------------------------
const run = (id, extra = {}) => ({
  id, ts: 1, engine: "llamacpp", status: "done", model: "llama", quant: "Q4_K_M", notes: "", sweepId: null, ...extra,
});

test("los filtros van y vuelven de la dirección, sin lo que está por defecto", () => {
  const f = filtersFromParams(new URLSearchParams("q=llama&sort=speed"));
  assert.deepEqual(f, { q: "llama", status: "", engine: "", model: "", sort: "speed" });
  assert.deepEqual(paramsFromFilters(f), { q: "llama", sort: "speed" });
  assert.equal(filtersFromParams(new URLSearchParams("sort=raro")).sort, "recent");
  assert.equal(isFiltering({ ...f, q: " " }), false);
});

test("se busca por lo que se ve, sin tildes ni mayúsculas", () => {
  const runs = [run("a", { notes: "Compresión fuerte" }), run("b", { quant: "Q8_0" })];
  const ids = (q, extra = {}) => filterRuns(runs, { q, status: "", engine: "", model: "", ...extra }, names).map((r) => r.id);
  assert.deepEqual(ids("compresion"), ["a"]);
  assert.deepEqual(ids("LLAMA q8"), ["b"]);
  assert.deepEqual(ids("", { status: "error" }), []);
});

test("una comparación se agrupa y se ordena por compresión; si solo queda una, va suelta", () => {
  const runs = [run("a", { sweepId: "s", quant: "Q2_K" }), run("z"), run("b", { sweepId: "s", quant: "Q8_0" }), run("c", { sweepId: "t" })];
  const groups = groupRuns(runs);
  assert.deepEqual(groups.map((g) => g.runs.map((r) => r.id)), [["b", "a"], ["z"], ["c"]]);
  assert.equal(groups[0].sweep, "s");
  assert.equal(groups[2].sweep, undefined);
});

test("al ordenar por una cifra, lo que no la tiene va al final", () => {
  const groups = groupRuns([run("a"), run("b"), run("c")]);
  const summaries = { a: { speed: 5 }, c: { speed: 90 } };
  assert.deepEqual(sortGroups(groups, "speed", summaries, names).map((g) => g.key), ["c", "a", "b"]);
  assert.deepEqual(rangeOf(groups.flatMap((g) => g.runs), summaries, "speed"), [5, 90]);
  assert.equal(rangeOf(groups[1].runs, summaries, "speed"), null);
  assert.deepEqual(chunk(["a", "b", "c"], 2), [["a", "b"], ["c"]]);
});

// --- Comparar ---------------------------------------------------------------------------------
test("las medias se hacen sobre las preguntas que respondieron todas", () => {
  const a = summarizeRun(detail("a", [result("chat", { tps: 100 }), result("code", { tps: 10 })]));
  const b = summarizeRun(detail("b", [result("chat", { tps: 80 }), failed("code")]));
  const c = summarizeRun(detail("c", [failed("chat")]));
  const { shared, stats, silent } = fairStats([a, b, c]);
  assert.deepEqual(shared, ["chat"]);
  assert.equal(stats.a.speed, 100);
  assert.deepEqual(silent, ["c"]);
  assert.equal(winner("speed", stats).id, "a");
});

test("una pregunta con el enunciado cambiado no cuenta para el acierto", () => {
  const a = summarizeRun(detail("a", [result("chat", { quality: 100 }), result("code", { quality: 0 })]));
  const b = summarizeRun(detail("b", [result("chat", { quality: 0 }), result("code", { quality: 0 })]));
  const { stats, scored } = fairStats([a, b], ["chat"]);
  assert.deepEqual(scored, ["code"]);
  assert.equal(stats.a.score, 0);
  assert.equal(stats.a.speed, 50);
});

test("una diferencia menor que el margen es un empate", () => {
  const w = winner("speed", {
    a: { speed: 50, speedMargin: 1 },
    b: { speed: 49, speedMargin: 1 },
    c: { speed: 20, speedMargin: 1 },
  });
  assert.equal(w.id, "a");
  assert.deepEqual(w.tied, ["b"]);
  assert.equal(w.last.id, "c");
  // Sin margen guardado no se inventa uno.
  assert.deepEqual(winner("speed", { a: { speed: 50 }, b: { speed: 49 } }).tied, []);
  assert.deepEqual(winner("score", { a: { score: 90 }, b: { score: 87 } }).tied, ["b"]);
  assert.equal(winner("vram", { a: { vram: 7 }, b: { vram: 4 } }).id, "b");
  assert.equal(winner("vram", { a: { vram: 7 }, b: { vram: null } }), null);
});

test("al quitar una prueba, las demás conservan su color", () => {
  const first = assignSlots({}, ["a", "b", "c"], 3);
  assert.deepEqual(first, { a: 0, b: 1, c: 2 });
  assert.deepEqual(assignSlots(first, ["b", "c", "d"], 3), { b: 1, c: 2, d: 0 });
  assert.deepEqual(assignSlots({}, ["a", "b", "c"], 2), { a: 0, b: 1 });
});

test("filas de la gráfica: una por pregunta, sin las que nadie respondió", () => {
  const a = summarizeRun(detail("a", [result("chat"), failed("code")]));
  const b = summarizeRun(detail("b", [result("chat", { tps: 20 }), failed("code")]));
  assert.deepEqual(chartRows([a, b], "speed"), [
    { prompt: "chat", values: [{ id: "a", value: 50, margin: 1 }, { id: "b", value: 20, margin: 1 }] },
  ]);
});

test("la configuración pone delante lo que cambia", () => {
  const a = summarizeRun(detail("a", [result("chat")], { opts: { quant: "Q4_K_M", engine_opts: { contextLen: 8192 } } }));
  const b = summarizeRun(detail("b", [result("chat")], { opts: { quant: "Q8_0", engine_opts: { contextLen: 4096 } } }));
  const rows = configRows([a, b]);
  assert.deepEqual(rows.filter((r) => r.differs).map((r) => r.key), ["quant", "context"]);
  assert.equal(rows[0].key, "quant");
  assert.equal(differentHardware([a, b]), false);
  const c = summarizeRun({ ...detail("c", []), run: { ...detail("c", []).run, hw_json: "{}" } });
  assert.equal(differentHardware([a, c]), true);
});

test("un ajuste que no se guardó no cuenta como diferencia", () => {
  const a = summarizeRun(detail("a", [], { opts: { quant: "Q4_K_M", engine_opts: { contextLen: 4096 } } }));
  const b = summarizeRun(detail("b", [], { opts: { quant: "Q4_K_M", engine_opts: {} } }));
  assert.equal(configRows([a, b]).find((r) => r.key === "context").differs, false);
});

test("cada prueba se nombra por lo que la distingue", () => {
  const format = { model: (id) => id, engine: (id) => id, date: (ts) => `d${ts}` };
  const label = (list) => seriesLabels(list, format);
  const a = summarizeRun(detail("a", []));
  const b = summarizeRun(detail("b", [], { opts: { quant: "Q8_0" } }));
  assert.deepEqual(label([a, b]), { a: "Q4_K_M", b: "Q8_0" });
  const same = { ...a, id: "c", ts: 200 };
  assert.deepEqual(label([a, same]), { a: "Q4_K_M · d100", c: "Q4_K_M · d200" });
  assert.equal(new Set(Object.values(label([a, { ...a, id: "zzzz" }]))).size, 2);
});

test("ids de la dirección, sin repetir ni vacíos", () => {
  assert.deepEqual(parseIds("a, b,,a"), ["a", "b"]);
  assert.deepEqual(parseIds(null), []);
});
