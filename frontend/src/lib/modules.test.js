// node --test src/lib/modules.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  VIEW_MODULE,
  enabledMap,
  isModuleEnabled,
  isViewVisible,
  legacyModesToDisable,
} from "./modules.js";
import { en } from "../i18n/en.js";
import { es } from "../i18n/es.js";

// Los ids de módulo los define el backend. Se leen de su fuente para que este test falle
// si allí se añade o renombra uno y la UI se queda atrás.
const registryPy = readFileSync(
  fileURLToPath(new URL("../../../backend/modules/registry.py", import.meta.url)),
  "utf8"
);
const BACKEND_IDS = [...registryPy.matchAll(/^\s+id="([a-z_]+)",$/gm)].map((m) => m[1]);

test("se leen los módulos del backend", () => {
  assert.ok(BACKEND_IDS.length >= 10, `solo ${BACKEND_IDS.length} ids leídos de registry.py`);
  assert.equal(new Set(BACKEND_IDS).size, BACKEND_IDS.length);
});

test("cada vista condicionada apunta a un módulo que existe", () => {
  for (const [view, moduleId] of Object.entries(VIEW_MODULE)) {
    assert.ok(BACKEND_IDS.includes(moduleId), `${view} -> ${moduleId} no existe en el backend`);
  }
});

test("cada módulo del backend tiene nombre y descripción en los dos idiomas", () => {
  for (const dict of [en, es]) {
    for (const id of BACKEND_IDS) {
      assert.ok(dict.modules.names[id], `falta modules.names.${id}`);
      assert.ok(dict.modules.desc[id], `falta modules.desc.${id}`);
    }
  }
});

test("sin respuesta del backend se enseña todo", () => {
  assert.equal(enabledMap(null), null);
  assert.equal(isModuleEnabled(null, "serve"), true);
  assert.equal(isViewVisible("serve", null), true);
});

test("una vista se esconde solo si SU módulo está apagado", () => {
  const enabled = enabledMap([
    { id: "serve", enabled: false },
    { id: "benchmark", enabled: true },
  ]);
  assert.equal(isViewVisible("serve", enabled), false);
  assert.equal(isViewVisible("benchmark", enabled), true);
  // Un módulo que el backend no ha listado no se da por apagado.
  assert.equal(isViewVisible("history", enabled), true);
});

test("las vistas base se ven siempre", () => {
  const todoApagado = enabledMap(BACKEND_IDS.map((id) => ({ id, enabled: false })));
  for (const view of ["guide", "dashboard", "models", "engines", "modules", "settings"]) {
    assert.equal(isViewVisible(view, todoApagado), true, view);
  }
});

test("migración de los modos antiguos de localStorage", () => {
  assert.deepEqual(legacyModesToDisable('{"benchmark":true,"serve":true}'), []);
  assert.deepEqual(legacyModesToDisable("{}"), []);
  assert.deepEqual(legacyModesToDisable('{"serve":false}'), ["serve"]);
  assert.deepEqual(legacyModesToDisable('{"benchmark":false}'), [
    "benchmark",
    "quality",
    "history",
  ]);
  // El invariante viejo: con los dos apagados mandaba benchmark encendido.
  assert.deepEqual(legacyModesToDisable('{"benchmark":false,"serve":false}'), ["serve"]);
  // Basura en localStorage no apaga nada.
  assert.deepEqual(legacyModesToDisable("no es json"), []);
  assert.deepEqual(legacyModesToDisable("null"), []);
  assert.deepEqual(legacyModesToDisable('"texto"'), []);
});

test("la migración solo nombra módulos que existen", () => {
  for (const id of legacyModesToDisable('{"benchmark":false}').concat(
    legacyModesToDisable('{"serve":false}')
  )) {
    assert.ok(BACKEND_IDS.includes(id), id);
  }
});

// --- Paridad de traducciones: no había nada que la comprobase -----------------------------

function claves(obj, prefijo = "") {
  return Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === "object" ? claves(v, `${prefijo}${k}.`) : [`${prefijo}${k}`]
  );
}

test("en.js y es.js tienen exactamente las mismas claves", () => {
  const enKeys = new Set(claves(en));
  const esKeys = new Set(claves(es));
  const soloEn = [...enKeys].filter((k) => !esKeys.has(k));
  const soloEs = [...esKeys].filter((k) => !enKeys.has(k));
  assert.deepEqual(soloEn, [], "claves que faltan en es.js");
  assert.deepEqual(soloEs, [], "claves que sobran en es.js");
});
