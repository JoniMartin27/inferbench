// Orden y agrupación del glosario en Ayuda, y su buscador.
export const GLOSSARY_GROUPS = [
  { id: "basics", keys: ["model", "engine", "params", "gguf", "token"] },
  { id: "memory", keys: ["vram", "quant", "context", "kv", "moe"] },
  {
    id: "measures",
    keys: ["speed", "ttft", "prefill", "score", "sweep", "compressionLoss", "sameTop", "perplexity", "kld"],
  },
  {
    id: "use",
    keys: ["temperature", "systemPrompt", "endpoint", "mcp", "speculative", "steps", "cfg", "seed"],
  },
];

// Sin tildes ni mayúsculas: «cuantizacion» tiene que encontrar «cuantización».
const plain = (text) =>
  String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

// entries: { clave: { name, short, more } }. Devuelve los grupos con las claves que casan.
export function searchGlossary(entries, query) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return GLOSSARY_GROUPS.map((group) => ({
    id: group.id,
    keys: group.keys.filter((k) => {
      const e = entries[k];
      const text = plain(`${e?.name} ${e?.short} ${e?.more}`);
      return e && words.every((w) => text.includes(w));
    }),
  })).filter((group) => group.keys.length);
}
