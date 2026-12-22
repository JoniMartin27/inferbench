// Búsqueda e interpolación de textos. Puro, para probarlo con `node --test`.

export function lookup(dict, key) {
  return key.split(".").reduce((node, part) => node?.[part], dict);
}

// {var} → valor. {n|resultado|resultados} → «1 resultado» / «3 resultados».
export function interpolate(text, vars = {}) {
  return text.replace(/\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g, (_, name, one, many) => {
    const value = vars[name];
    if (one !== undefined) return `${value} ${Number(value) === 1 ? one : many}`;
    return value == null ? "" : String(value);
  });
}

// Falta en el idioma → inglés; falta en los dos → la propia clave (se ve y se arregla).
export function translate(dicts, lang, key, vars) {
  const text = lookup(dicts[lang], key) ?? lookup(dicts.en, key);
  return typeof text === "string" ? interpolate(text, vars) : key;
}
