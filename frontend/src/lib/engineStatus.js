// En qué estado está un motor y cuál es la ÚNICA acción que toca. Sale de `detail_key` y
// `state`, nunca de los textos en inglés del backend. Los textos están en strings/engines.js.
import { isCloud } from "./domain.js";

const DOCKER_KEYS = ["sdkMissing", "startDockerDesktop", "installDockerDesktop"];
const ALIVE = { running: "ok", restarting: "warn", paused: "warn" };
// El motor se arrancó y ya no está: se dice, sin quitarle la opción de arrancarlo otra vez.
const ENDED = { exited: "neutral", dead: "bad", created: "neutral" };

const runtimeOf = (engine, name) => engine?.runtimes?.find((r) => r.runtime === name) ?? null;

// Puerto en el que escucha, tal como lo dan Docker y el programa nativo: { "8080/tcp": [{ HostPort }] }.
export function enginePort(engine) {
  if (engine?.status?.state !== "running") return null;
  const [first] = Object.values(engine.status.ports ?? {});
  return (Array.isArray(first) ? first[0]?.HostPort : first) ?? null;
}

export const dockerReady = (engine) => !!runtimeOf(engine, "docker")?.ready;

function dockerState(docker) {
  const known = DOCKER_KEYS.includes(docker?.detail_key);
  return {
    key: known ? docker.detail_key : "dockerError",
    tone: "warn",
    action: null,
    // Sin clave, el mensaje crudo del SDK es lo único que hay: va como detalle técnico.
    detail: known ? null : docker?.detail || null,
  };
}

function fromRuntimes(engine) {
  const id = engine.meta.id;
  const image = id === "stablediffusion";
  const native = runtimeOf(engine, "native");
  const docker = runtimeOf(engine, "docker");

  if (!native) {
    if (!docker) return { key: "unavailable", tone: "neutral", action: null };
    return docker.ready ? { key: "ready", tone: "ok", action: "start" } : dockerState(docker);
  }
  if (native.ready) return { key: "ready", tone: "ok", action: image ? "use" : "start" };
  // stable-diffusion.cpp no tiene instalador: se prepara solo al crear la primera imagen.
  if (image) return { key: "auto", tone: "neutral", action: "use" };

  switch (native.detail_key) {
    case "readyToDownload":
      return { key: "notDownloaded", tone: "neutral", action: "install" };
    case "binaryNoCuda":
      return { key: "incomplete", tone: "warn", action: "install" };
    case "notInstalled":
      return {
        key: "notInstalled",
        tone: "neutral",
        action: native.install_url ? "getProgram" : null,
        installUrl: native.install_url ?? null,
        secondary: docker?.ready ? "useDocker" : null,
      };
    case "notImplemented":
      return { key: "unavailable", tone: "neutral", action: null };
    default:
      return { key: "unknown", tone: "neutral", action: null, detail: native.detail || null };
  }
}

/*
  installing: último evento de instalación ({} recién empezada) o null.
  keySaved: true | false | undefined (aún no se sabe). keysOn: módulo de claves encendido.
  → { key, tone, action: stop|start|install|getProgram|use|key|null, secondary?, installUrl?,
      detail? }
*/
export function engineStatus(engine, { installing = null, keySaved, keysOn = true } = {}) {
  if (isCloud(engine.meta.id)) {
    if (!keysOn) return { key: "keysOff", tone: "neutral", action: "key" };
    if (keySaved === undefined) return { key: "checking", tone: "neutral", action: null };
    return keySaved
      ? { key: "keySaved", tone: "ok", action: null, secondary: "manageKey" }
      : { key: "noKey", tone: "neutral", action: "key" };
  }
  if (installing) return { key: "installing", tone: "accent", action: null };

  const state = engine.status?.state;
  if (ALIVE[state]) return { key: state, tone: ALIVE[state], action: "stop" };

  const base = fromRuntimes(engine);
  if (ENDED[state] && base.action === "start") return { ...base, key: state, tone: ENDED[state] };
  return base;
}
