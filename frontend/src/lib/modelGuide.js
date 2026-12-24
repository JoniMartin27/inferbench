// Ficha de un modelo y ficheros locales: de los datos del backend a lo que se cuenta. Puro.
import {
  ENGINES,
  canRunStatus,
  isBelowQualityFloor,
  isImageModel,
  modelAvailableOn,
  modelUses,
  quantBits,
  verdictRank,
} from "./domain.js";
import { realStatus } from "./catalog.js";
import { parseRun } from "./runs.js";

const basename = (path) => String(path ?? "").split(/[\\/]/).pop();

// --- Configuración recomendada ------------------------------------------------------------------

// Tipo de memoria de conversación → nombre de la compresión que se elige en Medir.
const KV_COMPRESSION = { f16: "quality", q8_0: "balanced", q4_0: "aggressive" };
export const compressionOfKv = (kv) => KV_COMPRESSION[kv] ?? null;

/*
  Cómo se reparte el modelo, sacado de los datos y no de los textos del backend:
  { kind: "gpu" | "layers" | "experts" | "cpu" | "shared", layers, total, experts, disk }
*/
export function placementOf(config, model) {
  const { status, flags = {}, moe_offload: experts } = config;
  const total = model.n_layer ?? null;
  const disk = status === "disk";
  if (status === "cpu") return { kind: "cpu", disk };
  const layers = typeof flags.ngl === "number" && total ? Math.min(flags.ngl, total) : null;
  if (experts > 0 && total) {
    return { kind: "experts", experts: Math.min(experts, total), layers, total, disk };
  }
  if (layers != null && layers < total) return { kind: "layers", layers, total, disk };
  return { kind: status === "ok" ? "gpu" : "shared", disk };
}

// Los mismos parámetros como los escribiría quien arranca llama-server a mano. Para otros
// motores no hay una línea fiable: se enseñan los valores.
export function technicalParams(config) {
  const { engine, quant, kv_cache: kv, context_len: ctx, moe_offload: experts, flags = {} } = config;
  if (engine !== "llamacpp") {
    return Object.entries({ quant, kv_cache: kv, context_len: ctx, ...flags })
      .filter(([, v]) => v != null)
      .map(([k, v]) => `${k} = ${v}`)
      .join("\n");
  }
  return [
    `-c ${ctx}`,
    flags.ngl != null && `-ngl ${flags.ngl}`,
    experts > 0 && `--n-cpu-moe ${experts}`,
    kv && `-ctk ${kv} -ctv ${kv}`,
    flags.flashAttn && "-fa on",
    flags.mlock && "--mlock",
    flags.noMmap && "--no-mmap",
    flags.cacheReuse > 0 && `--cache-reuse ${flags.cacheReuse}`,
  ]
    .filter(Boolean)
    .join(" ");
}

const published = (versions) => (versions ?? []).filter((v) => canRunStatus(v.status));

// La versión que sustituye a una que no está publicada: primero las de calidad suficiente,
// entre ellas la que mejor vaya, y a igualdad la menos comprimida.
function substitute(versions) {
  return [...published(versions)].sort(
    (a, b) =>
      isBelowQualityFloor(a.quant) - isBelowQualityFloor(b.quant) ||
      verdictRank(a.status) - verdictRank(b.status) ||
      quantBits(b.quant) - quantBits(a.quant),
  )[0];
}

/*
  safe: la mejor configuración sin bajar de la calidad recomendada, o null si no la hay.
  best: la que devuelve el optimizador, que baja la calidad lo que haga falta para que quepa.
  Se recomienda la primera; la segunda se ofrece aparte si gana velocidad, diciendo lo que cuesta.
  → { config, quant, replaced, lowQuality, faster } o null si no hay forma de usarlo.
*/
export function planFor({ model, safe, best, versions }) {
  const usable = (c) => c?.feasible && modelAvailableOn(model, c.engine);
  const config = usable(safe) ? safe : usable(best) ? best : null;
  if (!config) return null;
  const isPublished = (c) =>
    c.engine !== "llamacpp" || versions?.find((v) => v.quant === c.quant)?.status !== "nofile";
  const other = isPublished(config) ? null : substitute(versions);
  if (!isPublished(config) && !other) return null;
  const quant = other?.quant ?? config.quant;
  const faster =
    config !== best &&
    usable(best) &&
    isPublished(best) &&
    best.quant !== quant &&
    verdictRank(best.status) < verdictRank(config.status)
      ? best
      : null;
  return {
    config,
    quant,
    status: other?.status ?? config.status,
    replaced: !!other,
    lowQuality: isBelowQualityFloor(quant),
    faster,
  };
}

// Dirección de Medir con una configuración puesta.
export function measureLink({ model, quant, engine, compression, context, local }) {
  const params = new URLSearchParams();
  if (model) params.set("model", model);
  if (local) params.set("local", local);
  if (quant && quant !== "none") params.set("quant", quant);
  if (engine && engine !== "llamacpp") params.set("engine", engine);
  if (compression) params.set("compression", compression);
  if (context) params.set("context", context);
  return `/measure?${params}`;
}

// --- Versiones -----------------------------------------------------------------------------------

/*
  El backend calcula las versiones de un MoE sin el reparto de expertos que InferBench hace solo.
  Si la mejor configuración va repartida (`moe`) con una versión, las que pesan menos también.
*/
export function fixExpertVersions(versions, best) {
  if (best?.status !== "moe" || best.engine !== "llamacpp") return versions;
  const limit = quantBits(best.quant);
  return versions.map((v) =>
    ["partial", "cpu", "disk"].includes(v.status) && quantBits(v.quant) <= limit ? { ...v, status: "moe" } : v,
  );
}

// Nombre con el que se guardan las medidas de pérdida: el del fichero, sin la versión.
export function qualityName(model) {
  const file = basename(model?.hf_gguf?.file_template);
  return file.includes("{quant}") ? file.replace(/[-._]?\{quant\}.*$/, "") : null;
}

// { VERSIÓN: medida } de este modelo; vacío si no se ha medido.
export function lossByQuant(results, model) {
  const name = qualityName(model);
  const found = name && results?.find((r) => r.modelo === name);
  return Object.fromEntries(
    (found?.medidas ?? []).filter((m) => !m.error).map((m) => [m.quant.toUpperCase(), m]),
  );
}

// --- Motores --------------------------------------------------------------------------------------

/*
  problem: por qué no se puede (o qué falta): "notPublished" | "tooBig" | "notInstalled" | null.
  canMeasure: se puede mandar a Medir ya. llama.cpp se instala solo al medir.
  known: { motor: { status, quant } } calculado aparte (quant null: no se elige). El backend puntúa cada motor con la versión
  más comprimida que haga falta para que quepa, y eso contradiría al resto de la ficha.
*/
export function engineRows(list, model, known = {}) {
  return (list ?? [])
    .filter((e) => ENGINES[e.engine_id] && ENGINES[e.engine_id].group !== "cloud" && !ENGINES[e.engine_id].image)
    .map((e) => {
      const fixed = known[e.engine_id];
      const status = realStatus(fixed?.status ?? e.status, model, e.engine_id);
      const runs = canRunStatus(status);
      const installed = e.runtime_ready || e.engine_id === "llamacpp";
      return {
        id: e.engine_id,
        name: e.engine_name,
        status,
        quant: runs ? (fixed ? fixed.quant : e.best_quant) : null,
        installed,
        problem: status === "nofile" ? "notPublished" : !runs ? "tooBig" : !installed ? "notInstalled" : null,
        canMeasure: runs && installed,
        docker: ENGINES[e.engine_id].group === "docker",
        score: e.score,
      };
    })
    .sort(
      (a, b) =>
        b.canMeasure - a.canMeasure || verdictRank(a.status) - verdictRank(b.status) || b.score - a.score,
    );
}

// --- Si no cabe o va lento -------------------------------------------------------------------------

// Modelos que van fluidos y se parecen a este: mismo uso especial, luego misma familia, y mejor sin
// especialidades que este no tiene.
export function alternativesTo(model, rows, limit = 3) {
  const special = modelUses(model).filter((u) => u !== "chat");
  const extras = (m) => modelUses(m).filter((u) => u !== "chat" && !special.includes(u)).length;
  const likeness = (m) =>
    modelUses(m).filter((u) => special.includes(u)).length * 2 + (m.family === model.family ? 1 : 0);
  return rows
    .filter((r) => r.status === "ok" && r.model.id !== model.id && likeness(r.model) > 0)
    .sort(
      (a, b) =>
        likeness(b.model) - likeness(a.model) ||
        extras(a.model) - extras(b.model) ||
        b.model.params_b - a.model.params_b,
    )
    .slice(0, limit);
}

// Memoria de las gráficas que trabajan juntas en un modelo, y cuántas son.
export const gpuMemory = (hardware) => hardware.total_vram_gb ?? hardware.primary_vram_gb;
export const gpuCount = ({ gpus = [] }) => gpus.filter((g) => g.vendor === gpus[0].vendor).length;

export const totalMemory = (hardware) => (hardware ? (hardware.usable_vram_gb ?? hardware.primary_vram_gb) + hardware.ram_gb : null);

// Licencias que el propio nombre dice que excluyen el uso comercial.
export const isNonCommercial = (license = "") => /(^|-)nc(-|$)|research/i.test(license);

// --- Pruebas de este modelo --------------------------------------------------------------------------

// ¿Es ese fichero este modelo? De los de Hugging Face se sabe el nombre de cada uno.
function isFileOf(model, quant, file) {
  const source = model.hf_gguf;
  const listed = Object.values(source?.files ?? {});
  if (listed.length) return listed.some(([first]) => basename(first).toLowerCase() === file);
  return !!source && !!quant && basename(source.file_template.replace("{quant}", quant)).toLowerCase() === file;
}

// Medido por su nombre del catálogo, por el que usa otro motor o desde un fichero del disco.
export function runsOfModel(history, model) {
  const names = [model.id, model.ollama_tag, model.hf_repo].filter(Boolean);
  return (history ?? []).map(parseRun).filter((run) => {
    if (names.includes(run.model)) return true;
    const file = basename(run.opts.local_path).toLowerCase();
    return !!file && isFileOf(model, run.quant, file);
  });
}

// --- Ficheros locales ----------------------------------------------------------------------------------

/*
  model: se puede medir. projector: la parte que permite ver imágenes. part: pieza de un modelo
  de imagen o vídeo (ERNIE-Image, por ejemplo, declara «wan»). broken: no se ha podido leer.
*/
const PART_ARCH =
  /^(\?|t5|t5encoder|clip|flux|sd\d*|sdxl|unet|wan|ltxv|qwen_image|lumina2|hunyuan-video|hidream|cosmos|auraflow)$/i;
export function localKind(file) {
  if (file.error) return "broken";
  if (file.is_projector) return "projector";
  if (!file.architecture || PART_ARCH.test(file.architecture)) return "part";
  return "model";
}

// Modelo del catálogo al que corresponde un fichero, para enlazar su ficha.
export const catalogMatch = (file, models) =>
  (models ?? []).find((m) => !isImageModel(m) && isFileOf(m, file.quant, file.filename.toLowerCase()));

export function matchesFile(file, query) {
  const text = [file.filename, file.name, file.dir, file.architecture, file.quant].filter(Boolean).join(" ").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => text.includes(w));
}

export const totalSize = (files) => files.reduce((sum, f) => sum + (f.size_gb || 0), 0);

// --- El más grande que cabe -----------------------------------------------------------------------------

export const CONTEXT_PRESETS = [
  { id: "short", tokens: 4096 },
  { id: "long", tokens: 8192 },
  { id: "document", tokens: 32768 },
  { id: "book", tokens: 131072 },
];
export const CONTEXT_LIMITS = { min: 512, max: 1_048_576 };

// El backend no mira si el modelo admite tanto contexto: puede proponer uno que se queda corto.
export function contextCap(entry, models) {
  const max = models?.find((m) => m.id === entry?.id)?.max_ctx;
  return max && max < entry.context_len ? max : null;
}

// Tampoco descarta los modelos de imagen, que no conversan ni se miden.
export const isImageEntry = (entry, models) => !!models?.some((m) => m.id === entry?.id && isImageModel(m));

/*
  El mayor de una columna y con cuánta compresión basta: a igual modelo, la primera fila, que es
  la que menos comprime. field: "top_full_gpu" (sin contar la conversación en la RAM, que cabe pero
  frena) | "top_runnable".
*/
export function biggestOf(rows, field, models) {
  let found = null;
  for (const { preset, kv_in_ram: slow, [field]: entry } of rows) {
    if (!entry || isImageEntry(entry, models) || contextCap(entry, models)) continue;
    if (slow && field === "top_full_gpu") continue;
    if (!found || entry.params_b > found.entry.params_b) found = { preset, entry };
  }
  return found;
}
