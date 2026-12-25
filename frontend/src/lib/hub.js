// Modelos de Hugging Face que no están en el catálogo. Puro.

const PREFIX = "hf:";

// Mismo formato que el backend (core/hf_store.py): «hf:organización--modelo».
export const isHubId = (id) => String(id ?? "").startsWith(PREFIX);
export const repoOfHubId = (id) => id.slice(PREFIX.length).replace("--", "/");

// Lo que se pega en el buscador puede ser la dirección de la página o su nombre completo.
// → "organización/modelo", o null si es una búsqueda normal.
export function repoInQuery(query) {
  const text = query.trim().replace(/^https?:\/\/(www\.)?(huggingface\.co|hf\.co)\//i, "");
  const m = text.match(/^([A-Za-z0-9_][\w.-]*\/[A-Za-z0-9_][\w.-]*)(?:[/?#].*)?$/);
  return m && !/--|\.\./.test(m[1]) ? m[1] : null;
}
export const hubIdOf = (repo) => PREFIX + repo.replace("/", "--");

export const HUB_SORTS = ["trending", "downloads", "newest", "likes"];

// Tramos de tamaño, en miles de millones de parámetros. Los nombres están en strings/hub.js.
export const HUB_SIZES = {
  tiny: { max: 4 },
  small: { min: 4, max: 15 },
  medium: { min: 15, max: 40 },
  large: { min: 40, max: 130 },
  huge: { min: 130 },
};

export const DEFAULT_HUB_FILTERS = { query: "", sort: "trending", size: "" };

export function readHubFilters(params) {
  const sort = params.get("sort");
  const size = params.get("size");
  return {
    query: params.get("q") ?? "",
    sort: HUB_SORTS.includes(sort) ? sort : DEFAULT_HUB_FILTERS.sort,
    size: Object.hasOwn(HUB_SIZES, size ?? "") ? size : "",
  };
}

export function writeHubFilters({ query, sort, size }) {
  const out = new URLSearchParams();
  if (query) out.set("q", query);
  if (sort !== DEFAULT_HUB_FILTERS.sort) out.set("sort", sort);
  if (size) out.set("size", size);
  return out;
}

// Con el cursor, una página puede repetir algún modelo de la anterior.
export function hubRows(pages) {
  const seen = new Set();
  return (pages ?? []).flatMap((p) => p.rows).filter((r) => !seen.has(r.repo) && seen.add(r.repo));
}
