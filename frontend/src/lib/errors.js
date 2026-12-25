// Errores del backend convertidos en qué ha pasado y qué hacer, en el idioma de la interfaz.
// Módulo puro para poder probarlo con `node --test`. Los textos están en strings/errors.js.

// Motivos que el backend manda siempre con el mismo texto, en inglés. Lo que no esté aquí se
// enseña tal cual llega, que es mejor que esconderlo.
const KNOWN_DETAILS = [
  [/quantization sweep is running/i, "sweepRunning"],
  [/benchmark is running/i, "benchmarkRunning"],
  [/quantization measurement is running/i, "measurementRunning"],
  [/the Serve tab is serving/i, "servedElsewhere"],
  [/model is being served/i, "modelServed"],
  [/llama-perplexity is not installed/i, "perplexityMissing"],
  [/^Module '([\w-]+)' is disabled/i, "moduleDisabled"],
  [/run is still in progress/i, "runInProgress"],
  [/No configuration of .* fits on this hardware/i, "noFit"],
  [/does not fit in the VRAM available|out of memory|not enough (free )?VRAM/i, "noVram"],
  [/Engine not ready after/i, "loadTimeout"],
  [/None of the quantizations .* is published/i, "notPublished"],
  [/is private or asks you to accept its terms/i, "hubGated"],
  [/does not exist on Hugging Face/i, "hubNotFound"],
  [/Hugging Face is limiting requests/i, "hubBusy"],
  [/Could not reach Hugging Face|Hugging Face answered HTTP|Hugging Face sent an unexpected/i, "hubOffline"],
  [/has no GGUF file that llama\.cpp can load/i, "hubNoGguf"],
  [/does not publish all the parts of the model/i, "hubIncomplete"],
  [/is an add-on for another model/i, "hubAddon"],
  [/is not a text model \((.+)\)/i, "hubNotChat"],
  [/No published llama\.cpp version supports «(.+)»/i, "hubUnsupported"],
  [/does not support «(.+)» models, so it can't load/i, "hubUnsupported"],
  [/GGUF header of .* could not be read/i, "hubUnreadable"],
  [/Use the «owner\/model» name/i, "hubBadName"],
  [/API key is empty/i, "keyEmpty"],
  [/must (end|point).*\.gguf|UNC paths?/i, "ggufPath"],
];

export function isNetworkError(err) {
  return /failed to fetch|network ?error|load failed/i.test(err?.message || String(err || ""));
}

// Código HTTP de un error de la API, o null si ni siquiera hubo respuesta.
export function httpStatus(err) {
  if (typeof err?.status === "number") return err.status;
  const m = String(err?.message || "").match(/^HTTP (\d+)/);
  return m ? Number(m[1]) : null;
}

// FastAPI manda `detail` como texto, o como lista de errores de validación en un 422.
export function detailText(rawBody) {
  const raw = String(rawBody || "").trim();
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return raw; // cuerpo en texto plano
  }
  const detail = body?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((d) => (typeof d === "string" ? d : d?.msg))
      .filter(Boolean)
      .map((msg) => msg.replace(/^Value error, /, ""))
      .join(" · ");
  }
  return detail ? JSON.stringify(detail) : raw;
}

// Traduce un texto suelto del backend si es de los conocidos.
export function translateDetail(text, t) {
  for (const [re, key] of KNOWN_DETAILS) {
    const m = String(text || "").match(re);
    if (m) {
      const name = key === "moduleDisabled" ? t(`domain.module.name.${m[1]}`) : m[1];
      return t(`errors.${key}`, { name });
    }
  }
  return text;
}

export function humanizeError(err, t, fallback) {
  const msg = err?.message || String(err || "");
  if (isNetworkError(err)) return t("errors.offline");
  const m = msg.match(/^HTTP (\d+)[^:]*:\s*([\s\S]*)$/);
  if (m) {
    const [, code, rawBody] = m;
    const detail = translateDetail(detailText(rawBody).slice(0, 240), t);
    if (detail) return detail;
    if (fallback) return fallback;
    return code[0] === "5" ? t("errors.internal") : t("errors.rejected", { code });
  }
  return translateDetail(msg, t) || fallback || t("errors.generic");
}
