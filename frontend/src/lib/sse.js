// Datos de un bloque SSE leído a mano (los `fetch` con POST no pueden usar EventSource).
export function parseSseData(block) {
  const line = block.split("\n").find((l) => l.startsWith("data: "));
  if (!line) return null;
  try {
    return JSON.parse(line.slice(6));
  } catch {
    return null;
  }
}
