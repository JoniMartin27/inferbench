import test from "node:test";
import assert from "node:assert/strict";

import * as glossary from "../i18n/strings/glossary.js";
import { GLOSSARY_GROUPS, searchGlossary } from "./glossaryGroups.js";

test("todas las entradas del glosario salen en Ayuda, una sola vez", () => {
  const grouped = GLOSSARY_GROUPS.flatMap((g) => g.keys);
  assert.deepEqual([...grouped].sort(), Object.keys(glossary.es).sort());
});

test("el buscador no distingue tildes ni mayúsculas", () => {
  const found = searchGlossary(glossary.es, "CUANTIZACION").flatMap((g) => g.keys);
  assert.ok(found.includes("quant"));
  assert.deepEqual(searchGlossary(glossary.es, "zzzz"), []);
});
