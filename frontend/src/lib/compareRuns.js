// Comparar pruebas: qué gana en qué, con qué margen, y qué cambia entre ellas. Recibe los
// resúmenes de lib/runSummary.js. Puro, sin React.
import { sortPrompts } from "./domain.js";
import { kvLabel } from "./exportResults.js";
import { averages } from "./runSummary.js";

// Más series en una misma gráfica no se distinguen por color. Las demás siguen en las tablas.
export const MAX_SERIES = 6;

export const METRICS = {
  speed: { better: "high", margin: "speedMargin" },
  score: { better: "high", threshold: 5 }, // se puntúa una respuesta: menos de 5 puntos no dice nada
  vram: { better: "low", threshold: 0.3 }, // memoria de todo el equipo: el escritorio la mueve
  ttft: { better: "low", margin: "ttftMargin" },
};
export const METRIC_KEYS = Object.keys(METRICS);

export function parseIds(param) {
  return [...new Set(String(param || "").split(",").map((s) => s.trim()).filter(Boolean))];
}

// Cada prueba conserva su color al quitar otra: la que entra ocupa el hueco libre.
export function assignSlots(previous, ids, max = MAX_SERIES) {
  const slots = {};
  for (const id of ids) if (previous[id] !== undefined) slots[id] = previous[id];
  const taken = new Set(Object.values(slots));
  for (const id of ids) {
    if (slots[id] !== undefined) continue;
    const free = Array.from({ length: max }, (_, i) => i).find((i) => !taken.has(i));
    if (free === undefined) break;
    slots[id] = free;
    taken.add(free);
  }
  return slots;
}

/*
  Medias sobre las MISMAS preguntas: una prueba con solo las fáciles saldría ganando sin serlo.
  excluded: preguntas cuyo enunciado cambió; no cuentan para el acierto.
  → { shared: [ids], scored: [ids], stats: { [runId]: { speed, … } }, silent: [ids sin respuestas] }
*/
export function fairStats(summaries, excluded = []) {
  const talking = summaries.filter((s) => s.answered > 0);
  const answers = talking.map((s) => new Set(s.items.filter((i) => !i.error).map((i) => i.prompt)));
  const shared = sortPrompts([...(answers[0] ?? [])].filter((id) => answers.every((a) => a.has(id))));
  const scored = shared.filter((id) => !excluded.includes(id));
  const stats = {};
  for (const s of talking) {
    const pick = (ids) => s.items.filter((i) => ids.includes(i.prompt));
    stats[s.id] = { ...averages(pick(shared)), score: averages(pick(scored)).score };
  }
  return { shared, scored, stats, silent: summaries.filter((s) => !s.answered).map((s) => s.id) };
}

// Una prueba antigua no guardó el margen: no se inventa uno.
const allowedGap = ({ margin, threshold }, a, b) => threshold ?? (a[margin] ?? 0) + (b[margin] ?? 0);

// ¿`a` es mejor que `b` por más de lo que se mueve la propia medida? En velocidad, Medir y
// Comparar usan este mismo criterio: enseñan las mismas pruebas seguidas. En acierto, Medir tiene
// su propio umbral (SAME_SCORE en lib/measureSummary.js).
export function clearlyBetter(metric, a, b) {
  const gap = METRICS[metric].better === "high" ? a[metric] - b[metric] : b[metric] - a[metric];
  return gap > allowedGap(METRICS[metric], a, b);
}

/*
  Quién gana en una medida. `tied`: las que quedan a una distancia que no supera el margen de
  la propia medida, así que no se puede decir que sean peores.
  null si hay menos de dos pruebas con esa cifra.
*/
export function winner(metric, stats) {
  const { better } = METRICS[metric];
  const rows = Object.entries(stats)
    .filter(([, s]) => s[metric] != null)
    .sort(([, a], [, b]) => (better === "high" ? b[metric] - a[metric] : a[metric] - b[metric]));
  if (rows.length < 2) return null;
  const [bestId, best] = rows[0];
  const others = rows.slice(1);
  return {
    id: bestId,
    value: best[metric],
    tied: others.filter(([, s]) => !clearlyBetter(metric, best, s)).map(([id]) => id),
    last: { id: rows.at(-1)[0], value: rows.at(-1)[1][metric] },
    count: rows.length,
  };
}

// Una fila por pregunta y, dentro, el valor de cada prueba.
export function chartRows(summaries, metric) {
  const prompts = sortPrompts([...new Set(summaries.flatMap((s) => s.items.map((i) => i.prompt)))]);
  return prompts
    .map((prompt) => ({
      prompt,
      values: summaries.map((s) => {
        const item = s.items.find((i) => i.prompt === prompt);
        return { id: s.id, value: item?.[metric] ?? null, margin: item?.[METRICS[metric].margin] ?? null };
      }),
    }))
    .filter((row) => row.values.some((v) => v.value != null));
}

const hardwareLabel = (hw) => (hw.gpus?.map((g) => g.name).join(" + ") || hw.cpu?.name) ?? null;

// Con qué se midió cada una. Orden de lo que más importa a lo que menos.
export const CONFIG_FIELDS = {
  model: (s) => s.model,
  quant: (s) => s.quant || null,
  engine: (s) => s.engine,
  kv: (s) => kvLabel(s.opts) || null,
  nkvo: (s) => s.opts.engine_opts?.nkvo ?? null,
  context: (s) => s.opts.engine_opts?.contextLen ?? s.opts.context_len ?? null,
  ngl: (s) => s.opts.engine_opts?.ngl ?? null,
  temperature: (s) => s.opts.sampling?.temperature ?? null,
  topP: (s) => s.opts.sampling?.top_p ?? null,
  prompts: (s) => s.items.length || null,
  hardware: (s) => hardwareLabel(s.hardware),
};

export function configRows(summaries) {
  const rows = Object.entries(CONFIG_FIELDS)
    .map(([key, read]) => {
      const values = Object.fromEntries(summaries.map((s) => [s.id, read(s)]));
      // Un dato que no se guardó (pruebas antiguas) no es una diferencia.
      const known = Object.values(values).filter((v) => v != null);
      return { key, values, differs: new Set(known).size > 1 };
    })
    .filter((row) => Object.values(row.values).some((v) => v != null));
  // Primero lo que cambia.
  return [...rows.filter((r) => r.differs), ...rows.filter((r) => !r.differs)];
}

export const differentHardware = (summaries) =>
  new Set(summaries.map((s) => CONFIG_FIELDS.hardware(s))).size > 1;

/*
  Nombre corto de cada prueba: solo lo que la distingue de las demás («Q4_K_M» si todas son del
  mismo modelo). Si no se distinguen en nada, la fecha.
  format: { model(id), engine(id), date(ts) }
*/
export function seriesLabels(summaries, format) {
  const parts = [
    (s) => format.model(s.model),
    (s) => s.quant,
    (s) => format.engine(s.engine),
  ];
  const useful = parts.filter((part) => new Set(summaries.map((s) => part(s) || "")).size > 1);
  const label = (s) => useful.map((part) => part(s)).filter(Boolean).join(" · ") || s.quant || format.model(s.model);
  const count = (labels, l) => labels.filter((x) => x === l).length;
  const plain = summaries.map(label);
  // El tipo de KV solo ayuda cuando es lo único que separa a dos.
  const first = summaries.map((s, i) => {
    const kinds = new Set(summaries.filter((_, j) => plain[j] === plain[i]).map((o) => kvLabel(o.opts)));
    return kinds.size > 1 && kvLabel(s.opts) ? `${plain[i]} · KV ${kvLabel(s.opts)}` : plain[i];
  });
  const dated = summaries.map((s, i) => (count(first, first[i]) > 1 ? `${first[i]} · ${format.date(s.ts)}` : first[i]));
  return Object.fromEntries(
    summaries.map((s, i) => [s.id, count(dated, dated[i]) > 1 ? `${dated[i]} · ${s.id.slice(0, 4)}` : dated[i]]),
  );
}
