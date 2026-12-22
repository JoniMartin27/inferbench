import test from "node:test";
import assert from "node:assert/strict";

import * as strings from "../i18n/strings/engines.js";
import { engineStatus } from "./engineStatus.js";

const rt = (runtime, detail_key, ready = false, extra = {}) => ({
  runtime,
  detail_key,
  ready,
  detail: "raw",
  ...extra,
});
const engine = (id, runtimes = [], state) => ({
  meta: { id },
  runtimes,
  status: state ? { state } : null,
});
const of = (e, opts) => {
  const s = engineStatus(e, opts);
  return [s.key, s.action];
};

test("cada detail_key del contrato tiene estado y acción", () => {
  const cases = [
    ["llamacpp", rt("native", "binaryCudaReady", true), ["ready", "start"]],
    ["llamacpp", rt("native", "binaryNoCuda"), ["incomplete", "install"]],
    ["llamacpp", rt("native", "readyToDownload"), ["notDownloaded", "install"]],
    ["stablediffusion", rt("native", "readyToDownload"), ["auto", "use"]],
    ["stablediffusion", rt("native", "binaryNoCuda"), ["auto", "use"]],
    ["stablediffusion", rt("native", "binaryCudaReady", true), ["ready", "use"]],
    ["ollama", rt("native", "installedExe", true), ["ready", "start"]],
    ["ollama", rt("native", "installed", true), ["ready", "start"]],
    ["ollama", rt("native", "notInstalled", false, { install_url: "u" }), ["notInstalled", "getProgram"]],
    ["ollama", rt("native", "notImplemented"), ["unavailable", null]],
    ["vllm", rt("docker", "dockerVersion", true), ["ready", "start"]],
    ["vllm", rt("docker", "dockerAvailable", true), ["ready", "start"]],
    ["vllm", rt("docker", "sdkMissing"), ["sdkMissing", null]],
    ["sglang", rt("docker", "startDockerDesktop"), ["startDockerDesktop", null]],
    ["tgi", rt("docker", "installDockerDesktop"), ["installDockerDesktop", null]],
    ["tgi", rt("docker", null), ["dockerError", null]],
  ];
  for (const [id, runtime, expected] of cases) {
    assert.deepEqual(of(engine(id, [runtime])), expected, `${id} ${runtime.detail_key}`);
  }
  assert.equal(engineStatus(engine("tgi", [rt("docker", null)])).detail, "raw");
});

test("Ollama sin instalar ofrece Docker si Docker funciona", () => {
  const s = engineStatus(
    engine("ollama", [
      rt("native", "notInstalled", false, { install_url: "u" }),
      rt("docker", "dockerVersion", true),
    ]),
  );
  assert.deepEqual([s.action, s.secondary, s.installUrl], ["getProgram", "useDocker", "u"]);
});

test("cada estado de proceso o contenedor", () => {
  const ready = [rt("docker", "dockerVersion", true)];
  const cases = {
    running: ["running", "stop"],
    restarting: ["restarting", "stop"],
    paused: ["paused", "stop"],
    exited: ["exited", "start"],
    dead: ["dead", "start"],
    created: ["created", "start"],
    missing: ["ready", "start"],
    "docker-unavailable": ["ready", "start"],
    stopped: ["ready", "start"],
  };
  for (const [state, expected] of Object.entries(cases)) {
    assert.deepEqual(of(engine("vllm", ready, state)), expected, state);
  }
  // Con Docker apagado manda lo que falta, no el estado del contenedor.
  assert.deepEqual(
    of(engine("vllm", [rt("docker", "startDockerDesktop")], "docker-unavailable")),
    ["startDockerDesktop", null],
  );
});

test("instalando manda sobre lo demás, incluso recién empezada", () => {
  const e = engine("llamacpp", [rt("native", "readyToDownload")]);
  assert.deepEqual(of(e, { installing: {} }), ["installing", null]);
});

test("motores en la nube según la clave", () => {
  const e = engine("openai");
  assert.deepEqual(of(e, { keySaved: true }), ["keySaved", null]);
  assert.deepEqual(of(e, { keySaved: false }), ["noKey", "key"]);
  assert.deepEqual(of(e, {}), ["checking", null]);
  assert.deepEqual(of(e, { keysOn: false }), ["keysOff", "key"]);
});

test("todos los estados posibles tienen texto en los dos idiomas", () => {
  const keys = [
    "running", "restarting", "paused", "exited", "dead", "created", "ready", "notDownloaded",
    "incomplete", "auto", "notInstalled", "unavailable", "unknown", "installing", "sdkMissing",
    "startDockerDesktop", "installDockerDesktop", "dockerError", "keySaved", "noKey", "keysOff",
    "checking",
  ];
  for (const lang of ["es", "en"]) {
    for (const key of keys) assert.ok(strings[lang].status[key]?.label, `${lang} ${key}`);
  }
});
