// Qué más cambia al encender o apagar una función (el backend lo arrastra solo: aquí se avisa).

function walk(modules, id, link, wanted) {
  const byId = new Map((modules ?? []).map((m) => [m.id, m]));
  const seen = new Set();
  const queue = [id];
  while (queue.length) {
    for (const next of byId.get(queue.shift())?.[link] ?? []) {
      if (!seen.has(next) && byId.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return [...seen].filter((m) => byId.get(m).enabled === wanted);
}

// Encendidas que se apagarán con `id`.
export const alsoTurnsOff = (modules, id) => walk(modules, id, "required_by", true);
// Apagadas que se encenderán con `id`.
export const alsoTurnsOn = (modules, id) => walk(modules, id, "requires", false);
