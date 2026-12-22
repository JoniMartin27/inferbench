// Errores del backend convertidos en un mensaje accionable, en el idioma de la UI.
// Módulo puro (sin React ni DOM) para poder probarlo con `node --test`.

// Motivos que el backend manda siempre con el mismo texto, en inglés. Se traducen por
// patrón; lo que no esté aquí se enseña tal cual llega, que es mejor que esconderlo.
const KNOWN_DETAILS = [
  [/quantization sweep is running/i, "errors.sweepRunning"],
  [/benchmark is running/i, "errors.benchmarkRunning"],
  [/quantization measurement is running/i, "errors.measurementRunning"],
  [/model is being served/i, "errors.modelServed"],
  [/llama-perplexity is not installed/i, "errors.perplexityMissing"],
  [/^Module '([\w-]+)' is disabled/i, "errors.moduleDisabled"],
];

export function isNetworkError(err) {
  return /failed to fetch|network ?error|load failed/i.test(err?.message || String(err || ""));
}

// Código HTTP de un error de `request()`, o null si ni siquiera hubo respuesta.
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
    if (m) return t(key, { name: m[1] });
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
