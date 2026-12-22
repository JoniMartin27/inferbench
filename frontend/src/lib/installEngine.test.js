// Instalación de motores por SSE, contra un servidor HTTP de verdad en el puerto de la API
// falseado: solo se sustituye `fetch` para apuntar a él.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { installEngine } from "../api/streams.js";

async function conStream(eventos, fn) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    // Mismo separador que sse_starlette (\r\n), y un corte en medio de un evento.
    const texto = eventos.map((e) => `event: x\r\ndata: ${JSON.stringify(e)}\r\n\r\n`).join("");
    const corte = texto.indexOf("\r\n\r\n") + 1;
    res.write(texto.slice(0, corte));
    setTimeout(() => res.end(texto.slice(corte)), 20);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const real = globalThis.fetch;
  globalThis.fetch = (url, opts) =>
    real(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`, opts);
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
    server.closeAllConnections();
    server.close();
  }
}

test("los eventos separados por CRLF se reciben", async () => {
  const vistos = [];
  await conStream([{ phase: "download", pct: 10 }, { phase: "ready" }], () =>
    installEngine("llamacpp", (e) => vistos.push(e.phase))
  );
  assert.deepEqual(vistos, ["download", "ready"]);
});

test("un fallo dentro del stream es un error, no una instalación terminada", async () => {
  await conStream([{ phase: "download", pct: 10 }, { phase: "error", message: "sin espacio" }], () =>
    assert.rejects(installEngine("llamacpp", () => {}), /^Error: sin espacio$/)
  );
});
