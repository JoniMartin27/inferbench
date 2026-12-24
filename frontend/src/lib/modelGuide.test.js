import test from "node:test";
import assert from "node:assert/strict";

import {
  alternativesTo,
  biggestOf,
  catalogMatch,
  contextCap,
  engineRows,
  fixExpertVersions,
  isNonCommercial,
  localKind,
  lossByQuant,
  measureLink,
  placementOf,
  planFor,
  qualityName,
  runsOfModel,
  technicalParams,
} from "./modelGuide.js";

const model = {
  id: "llama-3.2-1b",
  family: "llama",
  params_b: 1.2,
  n_layer: 48,
  tags: ["chat", "code"],
  modality: "text",
  hf_gguf: { repo: "b/L", file_template: "Llama-3.2-1B-Instruct-{quant}.gguf" },
  hf_repo: "meta/L",
  ollama_tag: "llama3.2:1b",
};
const config = (quant, status, extra = {}) => ({
  engine: "llamacpp",
  feasible: true,
  quant,
  status,
  kv_cache: "f16",
  context_len: 4096,
  flags: {},
  ...extra,
});

test("el reparto sale de los datos: entero, por capas o por expertos", () => {
  assert.equal(placementOf(config("Q4_K_M", "ok", { flags: { ngl: 999 } }), model).kind, "gpu");
  assert.deepEqual(placementOf(config("Q4_K_M", "partial", { flags: { ngl: 18 } }), model), {
    kind: "layers",
    layers: 18,
    total: 48,
    disk: false,
  });
  const moe = placementOf(config("Q8_0", "moe", { moe_offload: 45, flags: { ngl: 999 } }), model);
  assert.deepEqual([moe.kind, moe.experts, moe.layers, moe.total], ["experts", 45, 48, 48]);
  assert.equal(placementOf(config("Q4_K_M", "cpu", { flags: { ngl: 0 } }), model).kind, "cpu");
  assert.equal(placementOf(config("awq", "partial", { engine: "ollama" }), model).kind, "shared");
});

test("los parámetros técnicos son los de llama-server", () => {
  assert.equal(
    technicalParams(config("Q8_0", "moe", { moe_offload: 45, flags: { ngl: 999, flashAttn: true, cacheReuse: 256, mlock: false } })),
    "-c 4096 -ngl 999 --n-cpu-moe 45 -ctk f16 -ctv f16 -fa on --cache-reuse 256",
  );
});

test("se recomienda sin bajar de calidad, y lo más rápido se ofrece aparte", () => {
  const safe = config("Q4_K_M", "partial");
  const best = config("IQ1_S", "ok");
  const plan = planFor({ model, safe, best, versions: null });
  assert.equal(plan.quant, "Q4_K_M");
  assert.equal(plan.lowQuality, false);
  assert.equal(plan.faster.quant, "IQ1_S");
  assert.equal(planFor({ model, safe, best: config("Q4_K_M", "partial") }).faster, null);
});

test("sin nada con calidad suficiente se propone lo que quepa, avisando", () => {
  const plan = planFor({ model, safe: null, best: config("Q2_K", "partial") });
  assert.equal(plan.quant, "Q2_K");
  assert.equal(plan.lowQuality, true);
  assert.equal(planFor({ model, safe: null, best: { ...config(null, "fail"), feasible: false } }), null);
  assert.equal(planFor({ model: { ...model, hf_gguf: null }, safe: config("Q8_0", "ok"), best: null }), null);
});

test("si la versión recomendada no está publicada, la mejor de las que sí", () => {
  const versions = [
    { quant: "Q8_0", status: "partial" },
    { quant: "Q6_K", status: "nofile" },
    { quant: "Q5_K_M", status: "ok" },
    { quant: "Q4_K_M", status: "ok" },
    { quant: "Q2_K", status: "ok" },
  ];
  const plan = planFor({ model, safe: config("Q6_K", "ok"), best: null, versions });
  assert.deepEqual([plan.quant, plan.replaced, plan.status], ["Q5_K_M", true, "ok"]);
  const none = versions.map((v) => ({ ...v, status: "nofile" }));
  assert.equal(planFor({ model, safe: config("Q6_K", "ok"), best: null, versions: none }), null);
});

test("las versiones de un MoE menores que la que ya va bien también van bien", () => {
  const versions = [
    { quant: "Q8_0", status: "disk" },
    { quant: "Q5_K_M", status: "partial" },
    { quant: "Q4_K_M", status: "partial" },
    { quant: "Q2_K", status: "nofile" },
    { quant: "IQ1_S", status: "ok" },
  ];
  assert.deepEqual(
    fixExpertVersions(versions, config("Q5_K_M", "moe")).map((v) => v.status),
    ["disk", "moe", "moe", "nofile", "ok"],
  );
  assert.equal(fixExpertVersions(versions, config("Q5_K_M", "ok")), versions);
});

test("la pérdida medida se encuentra por el nombre del fichero", () => {
  assert.equal(qualityName(model), "Llama-3.2-1B-Instruct");
  assert.equal(qualityName({ hf_gguf: { file_template: "tinyllama-v1.0.{quant}.gguf" } }), "tinyllama-v1.0");
  assert.equal(qualityName({ hf_gguf: null }), null);
  const results = [
    { modelo: "Llama-3.2-1B-Instruct", medidas: [{ quant: "Q6_K", same_top_pct: 92 }, { quant: "Q2_K", error: "x" }] },
  ];
  assert.deepEqual(Object.keys(lossByQuant(results, model)), ["Q6_K"]);
  assert.deepEqual(lossByQuant(undefined, model), {});
});

test("motores: sin los de la nube ni el de imagen, y con el motivo de los que no", () => {
  const e = (engine_id, status, extra) => ({ engine_id, engine_name: engine_id, status, best_quant: "Q4_K_M", runtime_ready: true, score: 1, ...extra });
  const rows = engineRows(
    [
      e("openai", "api"),
      e("stablediffusion", "ok"),
      e("vllm", "partial"),
      e("ollama", "ok", { runtime_ready: false }),
      e("llamacpp", "ok", { runtime_ready: false }),
      e("tgi", "ok"),
    ],
    { ...model, hf_repo: "meta/L" },
  );
  assert.deepEqual(rows.map((r) => [r.id, r.problem, r.canMeasure]), [
    ["llamacpp", null, true],
    ["tgi", null, true],
    ["ollama", "notInstalled", false],
    ["vllm", "tooBig", false],
  ]);
  assert.equal(engineRows([e("ollama", "ok")], { ...model, ollama_tag: null })[0].problem, "notPublished");
});

test("motores: lo que ya se sabe de uno manda sobre la nota del backend", () => {
  const list = ["llamacpp", "ollama"].map((id) => ({
    engine_id: id,
    engine_name: id,
    status: "ok",
    best_quant: "IQ1_S",
    runtime_ready: true,
    score: 1,
  }));
  const rows = engineRows(list, model, {
    llamacpp: { status: "partial", quant: "Q6_K" },
    ollama: { status: "fail" },
  });
  assert.deepEqual(rows.map((r) => [r.id, r.status, r.quant, r.canMeasure]), [
    ["llamacpp", "partial", "Q6_K", true],
    ["ollama", "fail", null, false],
  ]);
  assert.equal(engineRows(list, model, { llamacpp: null })[0].quant, "IQ1_S");
  // La versión de Ollama es fija: no se enseña la que supuso el backend.
  const slow = engineRows(list, model, { ollama: { status: "partial", quant: null } }).find((r) => r.id === "ollama");
  assert.deepEqual([slow.status, slow.quant], ["partial", null]);
});

test("alternativas: fluidas y parecidas", () => {
  const row = (id, family, tags, params_b, status = "ok") => ({ status, model: { id, family, tags, params_b, modality: "text" } });
  const rows = [
    row("familia", "llama", ["chat"], 8),
    row("programa", "qwen", ["code"], 7),
    row("nada", "qwen", ["chat"], 7),
    row("lento", "llama", ["code"], 70, "partial"),
  ];
  assert.deepEqual(alternativesTo(model, rows).map((r) => r.model.id), ["programa", "familia"]);
});

test("pruebas del modelo, venga de donde venga", () => {
  const run = (id, opts) => ({ id, engine: "x", opts_json: JSON.stringify(opts) });
  const history = [
    run("a", { model: "llama-3.2-1b", quant: "Q8_0" }),
    run("b", { model: "llama3.2:1b" }),
    run("c", { model: "otro", quant: "Q4_K_M", local_path: "C:\\m\\Llama-3.2-1B-Instruct-Q4_K_M.gguf" }),
    run("d", { model: "otro", quant: "Q4_K_M", local_path: "C:\\m\\Otro-Q4_K_M.gguf" }),
    run("e", { model: "otro" }),
  ];
  assert.deepEqual(runsOfModel(history, model).map((r) => r.id), ["a", "b", "c"]);
});

test("ficheros locales: qué es cada uno y a qué ficha corresponde", () => {
  assert.equal(localKind({ architecture: "llama" }), "model");
  assert.equal(localKind({ architecture: "clip", is_projector: true }), "projector");
  assert.equal(localKind({ architecture: "?" }), "part");
  assert.equal(localKind({ architecture: "wan" }), "part");
  assert.equal(localKind({ architecture: null, error: "x" }), "broken");
  const file = { filename: "llama-3.2-1b-instruct-Q6_K.gguf", quant: "Q6_K" };
  assert.equal(catalogMatch(file, [model])?.id, "llama-3.2-1b");
  assert.equal(catalogMatch({ ...file, quant: null }, [model]), undefined);
});

test("licencias que excluyen el uso comercial", () => {
  assert.ok(isNonCommercial("cc-by-nc-4.0") && isNonCommercial("stabilityai-nc") && isNonCommercial("mistral-research"));
  assert.ok(!isNonCommercial("apache-2.0") && !isNonCommercial("nvidia-open"));
});

test("el más grande: con la menor compresión que basta y que admita ese contexto", () => {
  const entry = (id, params_b) => ({ id, params_b, context_len: 8192 });
  const rows = [
    { preset: "quality", top_full_gpu: entry("corto", 20) },
    { preset: "balanced", top_full_gpu: entry("nemo", 12) },
    { preset: "aggressive", top_full_gpu: entry("nemo", 12) },
    { preset: "extreme", top_full_gpu: null },
  ];
  const models = [{ id: "corto", max_ctx: 4096 }, { id: "nemo", max_ctx: 131072 }];
  assert.equal(contextCap(rows[0].top_full_gpu, models), 4096);
  const top = biggestOf(rows, "top_full_gpu", models);
  assert.deepEqual([top.preset, top.entry.id], ["balanced", "nemo"]);
  assert.equal(biggestOf(rows, "top_runnable", models), null);
  // Con la conversación en la RAM cabe uno mayor, pero ya no va a toda velocidad.
  const inRam = [...rows.slice(0, 3), { preset: "extreme", kv_in_ram: true, top_full_gpu: entry("mayor", 13) }];
  assert.equal(biggestOf(inRam, "top_full_gpu", models).entry.id, "nemo");
  // Un modelo de imagen no cuenta, aunque el backend lo proponga.
  const withImage = [{ preset: "quality", top_full_gpu: entry("flux", 14) }, ...rows.slice(1)];
  const all = [...models, { id: "flux", modality: "image", tags: ["image"] }];
  assert.equal(biggestOf(withImage, "top_full_gpu", all).entry.id, "nemo");
});

test("dirección de Medir: sin lo que Medir ya supone", () => {
  assert.equal(measureLink({ model: "a", quant: "Q8_0", engine: "llamacpp" }), "/measure?model=a&quant=Q8_0");
  assert.equal(measureLink({ model: "a", quant: "none", engine: "vllm" }), "/measure?model=a&engine=vllm");
  assert.equal(measureLink({ local: "C:\\a b.gguf" }), "/measure?local=C%3A%5Ca+b.gguf");
});
