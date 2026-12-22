import test from "node:test";
import assert from "node:assert/strict";

import { buildStartBody, explainError, parseEnv, startErrors, stopDependencies } from "./engineStart.js";

test("llama.cpp manda el fichero; los de Docker, el repositorio; Ollama, nada", () => {
  const llama = buildStartBody("llamacpp", {
    model: '"C:\\m\\a.gguf"',
    port: "",
    options: { ngl: "20", contextLen: "" },
  });
  assert.equal(llama.model_path, "C:\\m\\a.gguf");
  assert.equal(llama.port, null);
  assert.deepEqual(llama.engine_opts, { ngl: 20 });

  const vllm = buildStartBody("vllm", { model: "org/repo", port: "8001" });
  assert.equal(vllm.model_path, null);
  assert.equal(vllm.port, 8001);
  assert.deepEqual(vllm.engine_opts, { hf_model_id: "org/repo" });

  const ollama = buildStartBody("ollama", { model: "sobra", gpu: false });
  assert.deepEqual([ollama.model_path, ollama.gpu, ollama.engine_opts], [null, false, {}]);
});

test("lo que impide arrancar", () => {
  assert.deepEqual(startErrors("llamacpp", {}), { model: "noFile" });
  assert.deepEqual(startErrors("llamacpp", { model: "a.bin" }), { model: "notGguf" });
  assert.deepEqual(startErrors("tgi", {}), { model: "noRepo" });
  assert.deepEqual(startErrors("ollama", { port: "70000", env: "mal" }), { port: "port", env: "env" });
  assert.deepEqual(startErrors("ollama", { options: { numParallel: "0" } }), { options: "options" });
  assert.deepEqual(startErrors("llamacpp", { model: "a.GGUF" }), {});
});

test("variables de entorno por línea", () => {
  assert.deepEqual(parseEnv("A=1\r\n# nota\n\n B = x=y \nsin igual"), {
    env: { A: "1", B: "x=y" },
    badLines: [5],
  });
});

test("de qué depende detener un motor", () => {
  const active = { runs: [{ engine: "llamacpp" }], sweep: null };
  assert.deepEqual(stopDependencies("llamacpp", { active }), ["benchmark"]);
  assert.deepEqual(stopDependencies("vllm", { active }), []);
  const sweep = { runs: [], sweep: { completed: false } };
  assert.deepEqual(stopDependencies("llamacpp", { active: sweep, config: { engine: "llamacpp" } }), [
    "benchmark",
  ]);
  const serve = { served: true, engine: "llamacpp", phase: "ready" };
  assert.deepEqual(stopDependencies("llamacpp", { serve }), ["serve"]);
  assert.deepEqual(
    stopDependencies("llamacpp", { serve: { served: false, engine: "llamacpp", phase: "starting" } }),
    ["serve"],
  );
  assert.deepEqual(
    stopDependencies("llamacpp", { serve: { served: false, engine: "llamacpp", phase: "idle" } }),
    [],
  );
});

test("un error del backend sin traducir queda como detalle técnico", () => {
  const t = (k) => k;
  assert.deepEqual(explainError(new Error('HTTP 500: {"detail":"boom"}'), t, "g"), {
    text: "g",
    detail: "boom",
  });
  assert.deepEqual(explainError(new Error("HTTP 500: out of memory"), t, "g"), {
    text: "errors.noVram",
  });
  assert.deepEqual(explainError(new TypeError("Failed to fetch"), t, "g"), { text: "errors.offline" });
});
