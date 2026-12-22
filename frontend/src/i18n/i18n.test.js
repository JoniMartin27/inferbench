// Los textos: mismos en los dos idiomas, y ninguna clave usada en el código sin escribir.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { ENGINE_OPTIONS } from "../lib/engineOptions.js";
import { DICTS } from "./dicts.js";
import { interpolate, lookup, translate } from "./translate.js";

const SRC = fileURLToPath(new URL("..", import.meta.url));

const flat = (node, prefix = "") =>
  Object.entries(node ?? {}).flatMap(([k, v]) =>
    v && typeof v === "object" ? flat(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]],
  );

const sources = readdirSync(SRC, { recursive: true })
  .filter((f) => /\.jsx?$/.test(f) && !f.endsWith(".test.js") && !/i18n[\\/]strings/.test(f))
  .map((f) => [f, readFileSync(path.join(SRC, f), "utf8")]);

test("español e inglés tienen exactamente las mismas claves", () => {
  const en = new Set(flat(DICTS.en).map(([k]) => k));
  const es = new Set(flat(DICTS.es).map(([k]) => k));
  assert.deepEqual([...en].filter((k) => !es.has(k)), [], "faltan en español");
  assert.deepEqual([...es].filter((k) => !en.has(k)), [], "faltan en inglés");
});

test("las variables de cada texto son las mismas en los dos idiomas", () => {
  const vars = (s) => [...new Set([...String(s).matchAll(/\{(\w+)/g)].map((m) => m[1]))].sort();
  const es = new Map(flat(DICTS.es));
  for (const [key, text] of flat(DICTS.en)) assert.deepEqual(vars(es.get(key)), vars(text), key);
});

test("ninguna clave usada en el código está sin escribir", () => {
  const missing = [];
  for (const [file, code] of sources) {
    // t("a.b") entera, y t(`a.b.${x}`): al menos el tramo fijo tiene que existir.
    for (const [, key] of code.matchAll(/\bt\(\s*"([\w.-]+)"/g)) {
      if (typeof lookup(DICTS.es, key) !== "string") missing.push(`${file}: ${key}`);
    }
    for (const [, prefix] of code.matchAll(/\bt\(\s*`([\w.-]+)\.\$\{/g)) {
      if (typeof lookup(DICTS.es, prefix) !== "object") missing.push(`${file}: ${prefix}.*`);
    }
  }
  assert.deepEqual(missing, []);
});

test("cada <Term k> existe en el glosario", () => {
  const missing = [];
  for (const [file, code] of sources) {
    for (const [, k] of code.matchAll(/(?:<Term\s+k|\bterm)="([\w-]+)"/g)) {
      if (!DICTS.es.glossary[k]) missing.push(`${file}: ${k}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("cada opción de motor tiene etiqueta y explicación", () => {
  for (const places of Object.values(ENGINE_OPTIONS)) {
    for (const { key } of Object.values(places).flat()) {
      assert.ok(DICTS.es.options[key]?.label && DICTS.es.options[key]?.help, key);
    }
  }
});

test("interpolación, plural y recambio al inglés", () => {
  assert.equal(interpolate("{n|prueba|pruebas} de {m}", { n: 1, m: "x" }), "1 prueba de x");
  assert.equal(interpolate("{n|prueba|pruebas}", { n: 0 }), "0 pruebas");
  const dicts = { es: { a: {} }, en: { a: { b: "hi {x}" } } };
  assert.equal(translate(dicts, "es", "a.b", { x: 1 }), "hi 1");
  assert.equal(translate(dicts, "es", "a.c"), "a.c");
});
