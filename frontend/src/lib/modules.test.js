// Contraste entre lo que define el backend y lo que la interfaz da por hecho.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { ENGINES, PROMPTS } from "./domain.js";
import { enabledMap, isModuleEnabled, legacyModesToDisable, moduleForPath } from "./modules.js";
import { DICTS } from "../i18n/dicts.js";

const backend = (path) => readFileSync(new URL(`../../../backend/${path}`, import.meta.url), "utf8");

// Los ids los define el backend. Se leen de su fuente para que este test falle si allí se
// añade o renombra uno y la interfaz se queda atrás.
const MODULE_IDS = [...backend("modules/registry.py").matchAll(/^\s+id="([a-z_]+)",$/gm)].map((m) => m[1]);

test("cada módulo del backend tiene nombre y descripción en los dos idiomas", () => {
  assert.ok(MODULE_IDS.length >= 10, `solo ${MODULE_IDS.length} ids leídos de registry.py`);
  for (const [lang, dict] of Object.entries(DICTS)) {
    for (const id of MODULE_IDS) {
      assert.ok(dict.domain.module.name[id], `falta domain.module.name.${id} (${lang})`);
      assert.ok(dict.domain.module.desc[id], `falta domain.module.desc.${id} (${lang})`);
    }
  }
});

test("cada pregunta del backend está en la interfaz, con su dificultad y sus textos", () => {
  const real = JSON.parse(backend("data/prompts.json"));
  assert.deepEqual(PROMPTS.map((p) => p.id).sort(), real.map((p) => p.id).sort());
  for (const p of PROMPTS) {
    const source = real.find((r) => r.id === p.id);
    assert.equal(p.difficulty, source.difficulty, p.id);
    assert.equal(!!p.runsCode, !!source.code_tests, `${p.id}: ¿ejecuta código?`);
    for (const dict of Object.values(DICTS)) {
      assert.ok(dict.domain.prompt.name[p.id] && dict.domain.prompt.desc[p.id], p.id);
    }
  }
});

test("cada motor del backend está clasificado y descrito", () => {
  const files = ["llamacpp", "ollama", "vllm", "sglang", "tgi", "stablediffusion"];
  for (const id of files) assert.ok(ENGINES[id], id);
  const registry = backend("engines/registry.py");
  for (const id of ["openai", "anthropic", "openrouter", "nvidia"]) {
    assert.ok(registry.includes(`"${id}"`), `${id} ya no está en el backend`);
    assert.equal(ENGINES[id].group, "cloud");
  }
  for (const dict of Object.values(DICTS)) {
    for (const id of Object.keys(ENGINES)) assert.ok(dict.domain.engine.desc[id], id);
  }
});

test("cada ruta sabe de qué módulo depende, y ese módulo existe", () => {
  assert.equal(moduleForPath("/"), null);
  assert.equal(moduleForPath("/models/m/qwen"), null);
  assert.equal(moduleForPath("/measure"), "benchmark");
  assert.equal(moduleForPath("/measure/live"), "benchmark");
  assert.equal(moduleForPath("/measure/compression"), "quality");
  assert.equal(moduleForPath("/results/abc"), "history");
  assert.equal(moduleForPath("/use/connect"), "serve");
  for (const path of ["/measure", "/measure/compression", "/results", "/use"]) {
    assert.ok(MODULE_IDS.includes(moduleForPath(path)), path);
  }
});

test("sin respuesta del backend se enseña todo", () => {
  assert.equal(enabledMap(null), null);
  assert.equal(isModuleEnabled(null, "serve"), true);
  const enabled = enabledMap([{ id: "serve", enabled: false }]);
  assert.equal(isModuleEnabled(enabled, "serve"), false);
  // Un módulo que el backend no ha listado no se da por apagado.
  assert.equal(isModuleEnabled(enabled, "history"), true);
});

test("migración de los modos antiguos de localStorage", () => {
  assert.deepEqual(legacyModesToDisable('{"benchmark":true,"serve":true}'), []);
  assert.deepEqual(legacyModesToDisable("{}"), []);
  assert.deepEqual(legacyModesToDisable('{"serve":false}'), ["serve"]);
  assert.deepEqual(legacyModesToDisable('{"benchmark":false}'), ["benchmark", "quality", "history"]);
  // El invariante viejo: con los dos apagados mandaba benchmark encendido.
  assert.deepEqual(legacyModesToDisable('{"benchmark":false,"serve":false}'), ["serve"]);
  // Basura en localStorage no apaga nada.
  assert.deepEqual(legacyModesToDisable("no es json"), []);
  assert.deepEqual(legacyModesToDisable("null"), []);
  assert.deepEqual(legacyModesToDisable('"texto"'), []);
});

test("la migración solo nombra módulos que existen", () => {
  for (const raw of ['{"benchmark":false}', '{"serve":false}']) {
    for (const id of legacyModesToDisable(raw)) assert.ok(MODULE_IDS.includes(id), id);
  }
});
