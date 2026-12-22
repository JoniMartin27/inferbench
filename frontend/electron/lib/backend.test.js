import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
  classifyBackend,
  isAppUrl,
  isOtherVersion,
  isWebUrl,
  pendingWork,
} from "./backend.js";

test("reconoce nuestro backend y no otro programa que conteste JSON", () => {
  assert.deepEqual(classifyBackend({ ok: true, body: { status: "ok", version: "0.3.0" } }), {
    kind: "ours",
    version: "0.3.0",
  });
  assert.equal(classifyBackend({ ok: true, body: { status: "ok" } }).kind, "foreign");
  assert.equal(classifyBackend({ ok: true, body: null }).kind, "foreign");
  assert.equal(classifyBackend({ ok: false, body: { status: "ok", version: "1" } }).kind, "foreign");
});

test("puerto libre, colgado y ajeno se distinguen con errores de fetch de verdad", async () => {
  const mudo = http.createServer(() => {}); // acepta y no contesta nunca
  await new Promise((r) => mudo.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${mudo.address().port}/`;

  const colgado = await fetch(url, { signal: AbortSignal.timeout(100) }).catch((error) => ({ error }));
  assert.equal(classifyBackend(colgado).kind, "unresponsive");

  mudo.closeAllConnections();
  await new Promise((r) => mudo.close(r));
  const libre = await fetch(url).catch((error) => ({ error }));
  assert.equal(classifyBackend(libre).kind, "free");

  const ajeno = { error: Object.assign(new TypeError("x"), { cause: { code: "HPE_INVALID" } }) };
  assert.equal(classifyBackend(ajeno).kind, "foreign");
});

test("avisa solo si la versión es otra de verdad", () => {
  assert.equal(isOtherVersion("0.2.0", "0.3.0"), true);
  assert.equal(isOtherVersion("0.3.0", "0.3.0"), false);
  assert.equal(isOtherVersion("0.0.0+dev", "0.3.0"), false);
});

test("trabajo a medias a partir de los módulos ocupados", () => {
  assert.deepEqual(
    pendingWork([
      { id: "benchmark", busy: "A benchmark is running." },
      { id: "serve", busy: null },
      { id: "nuevo", title: "Nuevo", busy: "x" },
    ]),
    ["un benchmark en marcha", "Nuevo"]
  );
  assert.deepEqual(pendingWork(null), []);
});

test("al navegador solo salen enlaces web", () => {
  assert.equal(isWebUrl("https://fervon.dev"), true);
  for (const url of ["file:///C:/Windows/System32/calc.exe", "ms-settings:", "javascript:1", "x"]) {
    assert.equal(isWebUrl(url), false, url);
  }
});

test("la ventana solo navega dentro de la app", () => {
  const instalada = "file:///C:/app/dist/index.html";
  assert.equal(isAppUrl("file:///C:/app/dist/index.html#x", instalada), true);
  assert.equal(isAppUrl("file:///C:/otra.html", instalada), false);
  assert.equal(isAppUrl("https://fervon.dev", instalada), false);
  assert.equal(isAppUrl("http://localhost:5173/x", "http://localhost:5173"), true);
  assert.equal(isAppUrl("http://localhost:51730/", "http://localhost:5173"), false);
});
