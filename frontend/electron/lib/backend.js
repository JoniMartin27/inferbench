// Decisiones del proceso principal, sin importar `electron`: así se prueban con `node --test`.

// Qué hay en el :7777. `res` es { ok, status, body } o { error } de `fetch`.
//   ours         backend de InferBench sano
//   free         nadie escucha
//   unresponsive alguien escucha pero no contesta a tiempo (puede ser el nuestro, ocupado)
//   foreign      contesta otro programa
export function classifyBackend(res) {
  if (res.error) {
    const code = res.error.cause?.code || res.error.code;
    if (res.error.name === "AbortError" || res.error.name === "TimeoutError") {
      return { kind: "unresponsive" };
    }
    return { kind: code === "ECONNREFUSED" ? "free" : "foreign" };
  }
  const { ok, body } = res;
  if (ok && body?.status === "ok" && typeof body.version === "string") {
    return { kind: "ours", version: body.version };
  }
  return { kind: "foreign" };
}

// Un backend ejecutado sin instalar el paquete dice "0.0.0+dev": no hay con qué comparar.
export function isOtherVersion(backendVersion, appVersion) {
  return !backendVersion.startsWith("0.0.0") && backendVersion !== appVersion;
}

// Nombres de los módulos con trabajo a medias, de la respuesta de /api/modules.
const WORK_LABELS = {
  benchmark: "un benchmark en marcha",
  quality: "una medida de calidad en marcha",
  serve: "un modelo servido",
};
export function pendingWork(modules) {
  if (!Array.isArray(modules)) return [];
  return modules.filter((m) => m.busy).map((m) => WORK_LABELS[m.id] || m.title || m.id);
}

// Al navegador del sistema solo van enlaces web: `file:`, `ms-settings:` y demás esquemas
// abrirían programas del equipo.
export function isWebUrl(url) {
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

// ¿Es la propia app? En desarrollo, el mismo origen que Vite; instalada, su index.html.
export function isAppUrl(url, appUrl) {
  try {
    const a = new URL(url);
    const b = new URL(appUrl);
    if (b.protocol === "file:") return a.protocol === "file:" && a.pathname === b.pathname;
    return a.origin === b.origin;
  } catch {
    return false;
  }
}
