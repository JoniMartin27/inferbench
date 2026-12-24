import assert from "node:assert/strict";
import { test } from "node:test";
import { quantBits, quantLevel } from "./domain.js";
import { hubIdOf, hubRows, isHubId, readHubFilters, repoInQuery, repoOfHubId, writeHubFilters } from "./hub.js";
import { isOnDisk } from "./measureForm.js";
import { catalogMatch, qualityName, runsOfModel } from "./modelGuide.js";

test("el id de un modelo de Hugging Face va y vuelve", () => {
  const id = hubIdOf("unsloth/Qwen4-35B-A3B-GGUF");
  assert.equal(id, "hf:unsloth--Qwen4-35B-A3B-GGUF");
  assert.equal(repoOfHubId(id), "unsloth/Qwen4-35B-A3B-GGUF");
  assert.ok(isHubId(id));
  assert.ok(!isHubId("qwen3-8b"));
  assert.ok(!isHubId(undefined));
});

test("se puede pegar la dirección o el nombre completo de un modelo", () => {
  const repo = "unsloth/Qwen4-35B-A3B-GGUF";
  for (const text of [
    repo,
    ` ${repo} `,
    `https://huggingface.co/${repo}`,
    `https://huggingface.co/${repo}/tree/main`,
    `https://huggingface.co/${repo}?library=llama.cpp`,
    `hf.co/${repo}`.replace("hf.co", "https://hf.co"),
  ]) {
    assert.equal(repoInQuery(text), repo, text);
  }
  for (const text of ["qwen", "qwen 4", "a/../b", "a/b--c", ""]) assert.equal(repoInQuery(text), null, text);
});

test("los filtros se guardan en la dirección y lo desconocido se ignora", () => {
  const filters = { query: "qwen", sort: "downloads", size: "small" };
  assert.deepEqual(readHubFilters(writeHubFilters(filters)), filters);
  assert.equal(writeHubFilters({ query: "", sort: "trending", size: "" }).toString(), "");
  assert.deepEqual(readHubFilters(new URLSearchParams("sort=x&size=toString")), {
    query: "",
    sort: "trending",
    size: "",
  });
});

test("al cargar más no se repiten modelos", () => {
  const pages = [{ rows: [{ repo: "a/1" }, { repo: "a/2" }] }, { rows: [{ repo: "a/2" }, { repo: "a/3" }] }];
  assert.deepEqual(hubRows(pages).map((r) => r.repo), ["a/1", "a/2", "a/3"]);
  assert.deepEqual(hubRows(undefined), []);
});

test("las versiones que no están en la tabla tienen su nivel", () => {
  assert.equal(quantLevel("Q4_K_XL"), "balanced");
  assert.equal(quantLevel("Q2_K_L"), "minimal");
  assert.equal(quantLevel("TQ1_0"), "minimal");
  assert.equal(quantLevel("MXFP4"), "balanced");
  assert.equal(quantBits("lo-que-sea"), null);
});

const model = {
  id: "hf:a--b",
  tags: [],
  hf_gguf: {
    repo: "a/b",
    file_template: "Mi-Modelo-UD-{quant}.gguf",
    files: {
      Q8_0: ["Q8_0/Mi-Modelo-Q8_0-00001-of-00002.gguf", "Q8_0/Mi-Modelo-Q8_0-00002-of-00002.gguf"],
      Q4_K_XL: ["Mi-Modelo-UD-Q4_K_XL.gguf"],
    },
  },
};

test("los ficheros de un modelo de Hugging Face se reconocen por su nombre real", () => {
  const files = [
    { filename: "Mi-Modelo-Q8_0-00001-of-00002.gguf", path: "C:\\m\\a__b\\Q8_0\\Mi-Modelo-Q8_0-00001-of-00002.gguf" },
  ];
  assert.equal(isOnDisk(model, "Q8_0", files), true);
  assert.equal(isOnDisk(model, "Q4_K_XL", files), false);
  assert.equal(catalogMatch({ filename: files[0].filename, quant: "Q8_0" }, [model]), model);
  assert.equal(catalogMatch({ filename: "otro.gguf", quant: "Q8_0" }, [model]), undefined);
  assert.equal(qualityName(model), "Mi-Modelo-UD");
  const run = { id: "1", status: "done", model: "local", request_json: JSON.stringify({ engine_opts: {} }) };
  assert.deepEqual(runsOfModel([run], model), []);
});
