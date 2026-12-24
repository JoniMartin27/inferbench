import test from "node:test";
import assert from "node:assert/strict";

import {
  CATALOG_ENGINES,
  DEFAULT_FILTERS,
  catalogRows,
  defaultQuantFor,
  filterCatalog,
  groupByVerdict,
  isDefaultCalc,
  mergeExperts,
  pickRecommended,
  readFilters,
  realStatus,
  resetCalc,
  writeFilters,
} from "./catalog.js";

const model = (id, extra = {}) => ({
  id,
  name: id,
  family: "llama",
  params_b: 8,
  tags: ["chat"],
  modality: "text",
  is_moe: false,
  hf_gguf: {},
  hf_repo: "x/y",
  ollama_tag: "x",
  ...extra,
});
const compat = (m, status, total = 5) => ({ model: m, status, estimated_total_gb: total, max_context: 8192 });

test("los filtros van y vuelven por la dirección, y lo normal no se escribe", () => {
  assert.equal(writeFilters(DEFAULT_FILTERS).toString(), "");
  const filters = { ...DEFAULT_FILTERS, query: "qwen 7", use: "code", all: true, experts: false, contextLen: 8192 };
  assert.deepEqual(readFilters(new URLSearchParams(writeFilters(filters).toString())), filters);
});

test("una dirección con valores imposibles cae en los normales", () => {
  const filters = readFilters(new URLSearchParams("sort=x&engine=openai&kv=q9&context=abc"));
  assert.deepEqual(filters, DEFAULT_FILTERS);
  assert.equal(readFilters(new URLSearchParams("context=999999999")).contextLen, DEFAULT_FILTERS.contextLen);
});

test("volver a lo normal solo toca el cálculo, no la búsqueda", () => {
  const filters = { ...DEFAULT_FILTERS, query: "phi", quant: "Q8_0", experts: false };
  assert.equal(isDefaultCalc(filters), false);
  const reset = resetCalc(filters);
  assert.equal(isDefaultCalc(reset), true);
  assert.equal(reset.query, "phi");
});

test("al cambiar de motor, la versión es una que ese motor tiene", () => {
  assert.equal(defaultQuantFor(["Q8_0", "Q4_K_M"]), "Q4_K_M");
  assert.equal(defaultQuantFor(["none", "fp8", "awq"]), "awq");
  assert.equal(defaultQuantFor([]), "Q4_K_M");
  assert.ok(!CATALOG_ENGINES.includes("openai") && !CATALOG_ENGINES.includes("stablediffusion"));
});

test("un MoE que no cabe entero usa el cálculo con reparto; uno que cabe, no", () => {
  const big = model("big", { is_moe: true });
  const small = model("small", { is_moe: true });
  const dense = model("dense");
  const merged = mergeExperts(
    [compat(big, "partial"), compat(small, "ok"), compat(dense, "partial")],
    [compat(big, "moe"), compat(small, "moe"), compat(dense, "partial")],
  );
  assert.deepEqual(merged.map((r) => r.status), ["moe", "ok", "partial"]);
});

test("el veredicto cuenta con lo que el motor puede hacer de verdad", () => {
  const m = model("a");
  assert.equal(realStatus("partial", m, "llamacpp"), "partial");
  assert.equal(realStatus("partial", m, "vllm"), "fail", "vLLM no reparte con la RAM");
  const noGguf = model("b", { hf_gguf: null });
  assert.equal(realStatus("ok", noGguf, "llamacpp"), "nofile");
  assert.equal(realStatus("fail", noGguf, "llamacpp"), "fail", "no caber pesa más");
});

test("filtrar, contar lo escondido y apartar los de imagen", () => {
  const rows = catalogRows(
    [
      compat(model("fits", { params_b: 3 }), "ok"),
      compat(model("slow", { params_b: 30, tags: ["code"] }), "partial"),
      compat(model("huge", { params_b: 200 }), "fail"),
      compat(model("pic", { modality: "image", tags: ["image"] }), "ok"),
    ],
    "llamacpp",
  );
  const label = (use) => ({ code: "Programación" })[use] ?? use;
  const found = filterCatalog(rows, DEFAULT_FILTERS, label);
  assert.deepEqual(found.text.map((r) => r.model.id), ["fits", "slow"]);
  assert.deepEqual(found.image.map((r) => r.model.id), ["pic"]);
  assert.equal(found.image[0].status, null, "sin veredicto inventado");
  assert.equal(found.hidden, 1);
  assert.equal(filterCatalog(rows, { ...DEFAULT_FILTERS, all: true }, label).text.length, 3);
  assert.deepEqual(
    filterCatalog(rows, { ...DEFAULT_FILTERS, query: "programación" }, label).text.map((r) => r.model.id),
    ["slow"],
  );
  assert.deepEqual(
    filterCatalog(rows, { ...DEFAULT_FILTERS, sort: "largest", all: true }, label).text.map((r) => r.model.id),
    ["huge", "slow", "fits"],
  );
  const dated = rows.map((r) => ({ ...r, model: { ...r.model, released: { fits: "2025-09", slow: "2026-02" }[r.model.id] } }));
  assert.deepEqual(
    filterCatalog(dated, { ...DEFAULT_FILTERS, sort: "newest", all: true }, label).text.map((r) => r.model.id),
    ["slow", "fits", "huge"],
    "sin fecha, al final",
  );
  assert.deepEqual(groupByVerdict(found.text).map((g) => [g.status, g.rows.length]), [["ok", 1], ["partial", 1]]);
});

test("se proponen los que van fluidos y algún MoE, solo si están publicados", () => {
  const rec = (id, status, extra) => ({ model: model(id, extra), config: { engine: "llamacpp", status } });
  const list = [
    ...["a", "b", "c", "d", "e"].map((id) => rec(id, "ok")),
    rec("sin-gguf", "moe", { hf_gguf: null }),
    rec("moe", "moe"),
    rec("lento", "partial"),
    rec("imagen", "ok", { modality: "image" }),
  ];
  assert.deepEqual(pickRecommended(list).map((r) => r.model.id), ["a", "b", "c", "d", "moe"]);
  assert.deepEqual(pickRecommended([rec("lento", "partial")]).map((r) => r.model.id), ["lento"]);
  assert.deepEqual(pickRecommended(undefined), []);
  // Con la misma versión manda el veredicto de la lista: no puede salir fluido aquí y lento abajo.
  const tight = { ...rec("a", "ok"), config: { engine: "llamacpp", status: "ok", quant: "Q4_K_M" } };
  assert.deepEqual(pickRecommended([tight], [{ model: tight.model, status: "partial" }]), []);
  assert.equal(pickRecommended([tight], [{ model: tight.model, status: "ok" }]).length, 1);
});
