import test from "node:test";
import assert from "node:assert/strict";

import { firstSteps, largestFluid, pickRecommended } from "./home.js";

const model = (id, params_b, modality = "text") => ({ id, params_b, modality });
const rows = [
  { model: model("a", 3), status: "ok" },
  { model: model("b", 9), status: "ok" },
  { model: model("c", 30), status: "partial" },
  { model: model("img", 12, "image"), status: "ok" },
  { model: model("d", 70), status: "fail" },
];

test("el mayor que va fluido, sin contar los de imagen", () => {
  assert.equal(largestFluid(rows), 9);
  assert.equal(largestFluid([{ model: model("c", 30), status: "cpu" }]), null);
  assert.equal(largestFluid(undefined), null);
});

test("recomendados: fluidos primero, sin los que no caben ni los de imagen", () => {
  const recs = ["c", "img", "d", "b", "a"].map((id) => ({
    model: rows.find((r) => r.model.id === id).model,
  }));
  assert.deepEqual(
    pickRecommended(recs, rows).map((r) => r.model.id),
    ["b", "a", "c"],
  );
  assert.equal(pickRecommended(recs, rows, 1).length, 1);
});

const on = { benchmark: true, history: true, serve: true };

test("primeros pasos según lo hecho, y ninguno cuando está todo", () => {
  const state = (d) => firstSteps({ enabled: on, ...d }).map((s) => [s.id, s.done]);
  assert.deepEqual(state({}), [
    ["model", false],
    ["measure", false],
    ["use", false],
    ["compare", false],
  ]);
  const one = [{ status: "done" }, { status: "error" }];
  assert.deepEqual(state({ runs: one }).map(([, d]) => d), [true, true, false, false]);
  const two = [{ status: "done" }, { status: "done" }];
  assert.deepEqual(state({ runs: two, usedBefore: true }), []);
});

test("los pasos de una función apagada no salen", () => {
  const steps = firstSteps({ enabled: { benchmark: false, history: true, serve: false } });
  assert.deepEqual(steps.map((s) => s.id), ["model"]);
});
