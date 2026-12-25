// Formato de cifras, tamaños y fechas en el idioma de la interfaz. Sin dato → «—», nunca 0:
// un cero parecería una medida.
export const NO_DATA = "—";

const isNumber = (v) => typeof v === "number" && Number.isFinite(v);

export function formatNumber(value, lang = "es", decimals = 0) {
  if (!isNumber(value)) return NO_DATA;
  return new Intl.NumberFormat(lang, {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
    // «8.192» y «8192» mezclados en una columna se leen mal.
    useGrouping: "always",
  }).format(value);
}

// 1.234.567 → «1,2 M»: para cifras de las que solo importa el orden.
export const formatCompact = (value, lang = "es") =>
  new Intl.NumberFormat(lang, { notation: "compact", maximumFractionDigits: 1 }).format(value ?? 0);

export const formatGb = (value, lang) =>
  isNumber(value) ? `${formatNumber(value, lang, value < 10 ? 1 : 0)} GB` : NO_DATA;

export const formatPercent = (value, lang, decimals = 0) =>
  isNumber(value) ? `${formatNumber(value, lang, decimals)} %` : NO_DATA;

export const formatSpeed = (tps, lang, decimals = tps < 10 ? 1 : 0) =>
  isNumber(tps) ? `${formatNumber(tps, lang, decimals)} tok/s` : NO_DATA;

// Dos velocidades que se van a comparar en una frase: con los decimales que hagan falta para que no
// salga «120 frente a 120».
export function formatSpeeds(a, b, lang) {
  const pair = (decimals) => [formatSpeed(a, lang, decimals), formatSpeed(b, lang, decimals)];
  return [undefined, 1].map(pair).find(([x, y]) => x !== y) ?? pair(2);
}

export const formatMs = (ms, lang) => {
  if (!isNumber(ms)) return NO_DATA;
  return ms < 1000 ? `${formatNumber(ms, lang)} ms` : `${formatNumber(ms / 1000, lang, 1)} s`;
};

// Miles de millones de parámetros: «7B» es como los nombran los propios modelos.
export const formatParams = (b, lang) =>
  !isNumber(b) ? NO_DATA : b < 1 ? `${formatNumber(b * 1000, lang)}M` : `${formatNumber(b, lang, 1)}B`;

export function formatBytes(bytes, lang) {
  if (!isNumber(bytes)) return NO_DATA;
  const mb = bytes / 1024 ** 2;
  return mb < 1024 ? `${formatNumber(mb, lang)} MB` : `${formatNumber(mb / 1024, lang, 2)} GB`;
}

// Tokens → palabras aproximadas (0,75 palabras por token): da una idea del tamaño.
export const tokensToWords = (tokens) => Math.round((tokens * 0.75) / 100) * 100;

const toDate = (ts) => new Date(ts * 1000);

export const formatDateTime = (ts, lang = "es") =>
  isNumber(ts)
    ? new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(toDate(ts))
    : NO_DATA;

// «2026-03» → «marzo de 2026».
export const formatMonth = (month, lang = "es") =>
  month
    ? new Intl.DateTimeFormat(lang, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01`))
    : NO_DATA;

const STEPS = [
  ["year", 31536000],
  ["month", 2592000],
  ["week", 604800],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
];

export function formatRelative(ts, lang = "es", now = Date.now() / 1000) {
  if (!isNumber(ts)) return NO_DATA;
  const diff = ts - now;
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  for (const [unit, seconds] of STEPS) {
    if (Math.abs(diff) >= seconds) return rtf.format(Math.round(diff / seconds), unit);
  }
  return rtf.format(0, "minute");
}
