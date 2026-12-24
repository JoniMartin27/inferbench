// Usar: cargar un modelo, conversar, crear imágenes y conectar otras apps.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  DEFAULT_CHAT_SETTINGS,
  answerFrom,
  buildChatBody,
  buildMessages,
  chatFailure,
  contextUse,
  parseBlocks,
  parseInline,
  splitThinking,
  temperatureOf,
} from "./chat.js";
import { MCP_TOOLS, chatExamples, mcpConfig, mcpUrl } from "./connect.js";
import {
  EMPTY_IMAGE,
  addImage,
  buildLoadBody,
  contextError,
  imageBody,
  imageErrors,
  loadFailure,
  resetForModel,
  shapeOf,
  usableQuants,
} from "./serveForm.js";

const turn = (user, text, extra = {}) => ({ id: user, user, answer: text ? { text } : null, error: null, ...extra });

test("se envía la conversación entera, con las instrucciones delante", () => {
  const turns = [turn("hola", "buenas"), turn("¿y tú?")];
  assert.deepEqual(buildMessages(turns, " Sé breve "), [
    { role: "system", content: "Sé breve" },
    { role: "user", content: "hola" },
    { role: "assistant", content: "buenas" },
    { role: "user", content: "¿y tú?" },
  ]);
  assert.equal(buildMessages(turns)[0].role, "user");
});

test("lo que falló o se detuvo no se envía, ni lo que el modelo pensó", () => {
  const turns = [turn("a", null, { error: "x" }), turn("b", "<think>mmm</think>sí"), turn("c")];
  assert.deepEqual(buildMessages(turns).map((m) => m.content), ["b", "sí", "c"]);
});

test("ajustes: la creatividad se envía como número y dentro de sus límites", () => {
  const body = buildChatBody([turn("a")], { ...DEFAULT_CHAT_SETTINGS, temperature: "0.2", maxTokens: 256 });
  assert.equal(body.temperature, 0.2);
  assert.equal(body.max_tokens, 256);
  assert.deepEqual(["", "3", "x", "0", "2"].map(temperatureOf), [null, null, null, 0, 2]);
});

test("una respuesta que agota la longitud máxima está cortada", () => {
  const reply = { content: "x", tps: 80, model_id: "m", usage: { completion_tokens: 256, total_tokens: 300 } };
  assert.equal(answerFrom(reply, 256).cut, true);
  assert.equal(answerFrom(reply, 512).cut, false);
  assert.deepEqual(answerFrom({ content: "" }, 5), { text: "", tps: null, tokens: null, total: null, model: null, cut: false });
});

test("aviso de contexto: parte de la cuenta real del motor", () => {
  const turns = [turn("a", "b", { answer: { text: "b", total: 3000 } })];
  assert.equal(contextUse({ turns, context: 4096 }).level, "ok");
  assert.equal(contextUse({ turns, context: 3500 }).level, "high");
  assert.equal(contextUse({ turns, context: 3100 }).level, "full");
  assert.equal(contextUse({ turns, context: 4096, draft: "x".repeat(3500) }).level, "full");
  assert.equal(contextUse({ turns: [], context: 4096 }).used, 0);
  assert.equal(contextUse({ turns, context: null }), null);
});

test("fallos del chat", () => {
  assert.equal(chatFailure('HTTP 400: "request (900 tokens) exceeds the available context size (512 tokens)"'), "context");
  assert.equal(chatFailure("The served engine is no longer running."), "gone");
  assert.equal(chatFailure('HTTP 502 /api/serve/chat: {"detail":"Could not reach the served engine: "}'), "timeout");
  assert.equal(chatFailure('{"detail":"Could not reach the served engine: All connection attempts failed"}'), "gone");
  assert.equal(chatFailure("The model spent all its tokens thinking, with no answer. Raise max_tokens."), "thinking");
  assert.equal(chatFailure("otra cosa"), null);
});

test("bloques de código, títulos y texto; un bloque sin cerrar sigue siendo código", () => {
  assert.deepEqual(parseBlocks("## Título\nHola\n\n```python\nx = 1\n```\nfin"), [
    { type: "heading", text: "Título" },
    { type: "text", text: "Hola" },
    { type: "code", lang: "python", text: "x = 1" },
    { type: "text", text: "fin" },
  ]);
  assert.deepEqual(parseBlocks("```js\na"), [{ type: "code", lang: "js", text: "a" }]);
  assert.deepEqual(parseBlocks("<b>no</b>"), [{ type: "text", text: "<b>no</b>" }]);
  assert.deepEqual(parseBlocks(""), []);
});

test("negrita y código en línea, sin tocar lo demás", () => {
  assert.deepEqual(parseInline("un **dato** y `x*y` y 2 * 3"), [
    { type: "text", text: "un " },
    { type: "bold", text: "dato" },
    { type: "text", text: " y " },
    { type: "code", text: "x*y" },
    { type: "text", text: " y 2 * 3" },
  ]);
  assert.deepEqual(parseInline("2 ** 3 ** 4"), [{ type: "text", text: "2 ** 3 ** 4" }]);
});

test("el razonamiento se separa, aunque se corte a mitad", () => {
  assert.deepEqual(splitThinking("<think>a</think>\nb"), { thinking: "a", text: "b" });
  assert.deepEqual(splitThinking("<think>a"), { thinking: "a", text: "" });
  assert.deepEqual(splitThinking("b"), { thinking: "", text: "b" });
});

// --- Cargar -----------------------------------------------------------------------------------
const text = { id: "llama", modality: "text", max_ctx: 8192 };
const image = { id: "sd", modality: "image", max_ctx: 0 };

test("en automático no se fija ni versión ni contexto; una imagen usa su motor", () => {
  assert.deepEqual(buildLoadBody({ quant: "", context: "" }, text), {
    model_id: "llama", engine: "llamacpp", quant: null, context: null,
  });
  assert.equal(buildLoadBody({ quant: "Q8_0", context: "4096" }, text).context, 4096);
  assert.deepEqual(buildLoadBody({ quant: "Q8_0", context: "4096" }, image), {
    model_id: "sd", engine: "stablediffusion", quant: null, context: null,
  });
});

test("contexto dentro de lo que admite el modelo", () => {
  assert.equal(contextError("", text), null);
  assert.equal(contextError("4096", text), null);
  assert.deepEqual(contextError("9000", text), { min: 256, max: 8192 });
  assert.ok(contextError("1.5", text));
});

test("solo se ofrecen versiones que funcionan y están publicadas", () => {
  const rows = [{ quant: "a", status: "ok" }, { quant: "b", status: "nofile" }, { quant: "c", status: "fail" }];
  assert.deepEqual(usableQuants(rows).map((q) => q.quant), ["a"]);
  assert.deepEqual(usableQuants(undefined), []);
});

test("motivos de una carga fallida", () => {
  assert.equal(loadFailure("The engine process exited unexpectedly."), "exited");
  assert.equal(loadFailure("Could not serve the model: Q9 unavailable (HTTP 404)"), "missing");
  assert.equal(loadFailure("Could not serve the model: Download of x failed with ConnectError"), "download");
  assert.equal(loadFailure("raro"), null);
});

// --- Imágenes ---------------------------------------------------------------------------------
test("lo que no se toca se omite: valen los valores del modelo", () => {
  assert.deepEqual(imageBody({ ...EMPTY_IMAGE, prompt: " un gato " }), { prompt: "un gato", negative_prompt: "", seed: -1 });
  const body = imageBody({ ...EMPTY_IMAGE, prompt: "x", size: "512x768", steps: "8", seedMode: "fixed", seed: "42", sampler: "euler" });
  assert.deepEqual(body, { prompt: "x", negative_prompt: "", seed: 42, steps: 8, width: 512, height: 768, sampler: "euler" });
});

test("límites del formulario de imagen", () => {
  assert.deepEqual(imageErrors(EMPTY_IMAGE), {});
  assert.deepEqual(imageErrors({ ...EMPTY_IMAGE, steps: "0", cfg: "31" }), { steps: "range", cfg: "range" });
  assert.deepEqual(imageErrors({ ...EMPTY_IMAGE, width: "9999" }), {}, "no se mira lo que no se usa");
  assert.deepEqual(imageErrors({ ...EMPTY_IMAGE, size: "custom", width: "500", height: "512" }), { width: "step" });
  assert.deepEqual(imageErrors({ ...EMPTY_IMAGE, seedMode: "fixed" }), { seed: "range" });
  assert.equal(shapeOf(512, 768), "portrait");
});

test("al cambiar de modelo se conserva la descripción, no los ajustes; la galería tiene tope", () => {
  const form = resetForModel({ ...EMPTY_IMAGE, prompt: "x", steps: "40" });
  assert.deepEqual([form.prompt, form.steps], ["x", ""]);
  assert.equal(addImage(Array(24).fill("a"), "b").length, 24);
});

// --- Conectar ---------------------------------------------------------------------------------
test("las herramientas MCP anunciadas son las del servidor", () => {
  const source = readFileSync(new URL("../../../backend/mcp_server.py", import.meta.url), "utf8");
  const real = [...source.matchAll(/@mcp\.tool\(\)\s+async def (\w+)/g)].map((m) => m[1]);
  assert.deepEqual([...MCP_TOOLS].sort(), real.sort());
});

test("configuración MCP: JSON válido con la ruta de Windows escapada", () => {
  const real = { command: "C:\\Program Files\\InferBench\\inferbench-backend.exe", args: ["--mcp"] };
  assert.deepEqual(JSON.parse(mcpConfig(real)).mcpServers.inferbench, real);
  assert.equal(JSON.parse(mcpConfig(null, "RUTA")).mcpServers.inferbench.command, "RUTA");
  assert.equal(mcpUrl(""), "http://127.0.0.1:7777/mcp/");
});

test("los ejemplos escapan las comillas de cada lenguaje", () => {
  const { powershell, curl, python } = chatExamples({ endpoint: "http://x/v1", model: "m", question: "it's \"ok\"" });
  assert.ok(powershell.includes("it''s"));
  assert.ok(curl.includes("it'\\''s"));
  assert.ok(python.includes('"it\'s \\"ok\\""'));
  assert.ok(curl.includes("http://x/v1/chat/completions"));
});
