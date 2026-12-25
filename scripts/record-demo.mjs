// Grabador de la demo de InferBench. Traduce docs/DEMO-GUION.md: si cambias una escena aquí,
// cambia el guion, y al revés.
//
// Maneja la interfaz de verdad contra el backend de verdad. No simula ni acelera nada: la
// comparación se mide en la GPU mientras se graba, y la respuesta de la conversación la escribe
// el modelo en ese momento. Lo que sobra no se graba: solo entra lo que ocurre entre
// `camera.roll()` y `camera.cut()`. De la toma sale el GIF con scripts/build-demo-gif.sh.
//
// Los botones se buscan por su rol y por el texto que pinta la app, leído de sus propios
// ficheros de idioma: cambiar un texto o una clase de CSS no rompe el grabador.
//
// Playwright no es dependencia del repo. Se lanza desde una carpeta que lo tenga instalado:
//   cd C:/tmp/pw-runner; node <repo>/scripts/record-demo.mjs
// Usa el Chrome del equipo y necesita ffmpeg en el PATH.
//
// Variables:
//   IB_FE       URL de la interfaz                  (http://localhost:5180)
//   IB_OUT_DIR  dónde se dejan toma.mp4 y escaleta.txt (C:/tmp/ib-rec)
//   IB_LANG     "en" o "es"                          (en)
//   IB_THEME    "light" o "dark"                     (light)
//   IB_DRY=1    ensayo: recorre lo que no usa la GPU, no mide nada y deja su vídeo en ensayo/
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { join } from "node:path";
import { DICTS } from "../frontend/src/i18n/dicts.js";
import { translate } from "../frontend/src/i18n/translate.js";

const { chromium } = createRequire(join(process.cwd(), "x.js"))("playwright");

const FE = process.env.IB_FE || "http://localhost:5180";
const LANG = process.env.IB_LANG || "en";
const THEME = process.env.IB_THEME || "light";
const DRY = process.env.IB_DRY === "1";
// El ensayo va aparte: con el mismo nombre, taparía una toma buena.
const OUT = join(process.env.IB_OUT_DIR || "C:/tmp/ib-rec", DRY ? "ensayo" : "");
const SIZE = { width: 1120, height: 700 };
const FPS = 12; // capturas por segundo; el GIF va a 10

const MODEL = { search: "llama 3.2 1b", name: "Llama 3.2 1B Instruct" };
const VERSIONS = ["Q6_K", "Q4_K_M"]; // las dos ya descargadas

const t = (key, vars) => translate(DICTS, LANG, key, vars);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const startsWith = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);

// --- Antes de grabar --------------------------------------------------------------------------

// Dos modelos en la misma gráfica falsean las dos medidas, y el otro puede ser de alguien.
// Los motores de Docker no salen aquí con su nombre: hay que mirarlos a mano.
const ENGINES = /llama-server|sd-server|sd-cli|llama-perplexity|ollama(_llama_server)?(\.exe)?\s*$/i;
const enginesOnGpu = (apps) => apps.split("\n").filter((l) => ENGINES.test(l));
const QUERY = ["--query-compute-apps=pid,process_name", "--format=csv,noheader"];

function assertGpuFree() {
  const busy = enginesOnGpu(execFileSync("nvidia-smi", QUERY, { encoding: "utf8" }));
  if (busy.length) throw new Error(`La GPU la está usando otro motor. No se graba:\n${busy.join("\n")}`);
}

// Con la CPU ocupada, la velocidad baja y varía mucho de una pregunta a otra.
async function warnIfBusy() {
  const read = () => cpus().reduce((sum, { times }) => ({ idle: sum.idle + times.idle, all: sum.all + Object.values(times).reduce((a, b) => a + b) }), { idle: 0, all: 0 });
  const before = read();
  await sleep(2000);
  const after = read();
  const busy = Math.round(100 - (100 * (after.idle - before.idle)) / (after.all - before.all));
  console.log(`CPU ocupada antes de grabar: ${busy} %`);
  if (busy > 40) console.warn("  El equipo está ocupado: las cifras no van a ser representativas.");
}

// Mientras se mide solo puede haber un motor, el nuestro. Si entra otro, la toma no vale.
function watchGpu() {
  let problem = null;
  const timer = setInterval(() => {
    execFile("nvidia-smi", QUERY, { encoding: "utf8" }, (error, out = "") => {
      const found = enginesOnGpu(out);
      if (error) problem = `No se ha podido vigilar la GPU: ${error.message}`;
      else if (found.length > 1) problem = `Otro motor ha usado la GPU durante la medición:\n${found.join("\n")}`;
    });
  }, 2000);
  return () => {
    clearInterval(timer);
    if (problem) throw new Error(`${problem}\nRepite la toma.`);
  };
}

// Deja la GPU como estaba, también si la toma se corta a mitad de una medición: la comparación
// corre en el backend y seguiría sola con la versión siguiente. Va por Node y no por la página,
// que puede estar cerrada.
async function releaseGpu(sweepId) {
  const call = async (method, path) => {
    const response = await fetch(new URL(path, FE), { method });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response.json();
  };
  if (sweepId) {
    await call("POST", `/api/benchmark/sweep/${sweepId}/stop`);
    const limit = Date.now() + 60_000;
    while (!(await call("GET", `/api/benchmark/sweep/${sweepId}`)).completed) {
      if (Date.now() > limit) throw new Error("La comparación sigue en marcha un minuto después de pararla.");
      await sleep(500);
    }
  }
  await call("POST", "/api/serve/unload");
  await call("POST", "/api/engines/llamacpp/stop");
}

// --- Cámara -----------------------------------------------------------------------------------

// Capturas a ritmo fijo, cada una con su hora: en el vídeo dura lo que duró en pantalla. Solo se
// captura entre roll() y cut(), para que fuera de cámara la grabación no le quite CPU a la medición.
// No se usa el vídeo de Playwright (VP8 a 1 Mbit/s, emborrona el texto) ni el screencast de Chrome
// (deja de entregar fotogramas con el equipo cargado).
async function openCamera(page) {
  const dir = join(OUT, "frames");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const scenes = [];
  const list = [];
  let count = 0;
  let rolling = null;

  async function shoot(scene) {
    while (!scene.done) {
      const at = Date.now();
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true });
      const file = `frames/${String(count++).padStart(5, "0")}.png`;
      writeFileSync(join(OUT, file), Buffer.from(data, "base64"));
      scene.shots.push({ file, at });
      await sleep(Math.max(0, 1000 / FPS - (Date.now() - at)));
    }
  }

  return {
    roll(name) {
      const scene = { name, shots: [], from: Date.now(), done: false };
      rolling = { scene, loop: shoot(scene) };
      rolling.loop.catch(() => {}); // si falla, lo cuenta cut(); aquí solo tumbaría Node
    },
    // Si la toma se corta con la cámara en marcha, que lo que se vea sea el motivo.
    async abort() {
      if (!rolling) return;
      rolling.scene.done = true;
      await rolling.loop.catch(() => {});
    },
    async cut() {
      const { scene, loop } = rolling;
      scene.done = true;
      const end = Date.now();
      await loop;
      const { shots } = scene;
      shots.forEach(({ file, at }, i) => {
        const next = shots[i + 1]?.at ?? Math.max(end, at + 1000 / FPS);
        list.push(`file '${file}'\nduration ${((next - at) / 1000).toFixed(3)}`);
      });
      const gaps = shots.slice(1).map((shot, i) => shot.at - shots[i].at);
      scenes.push({ name: scene.name, seconds: (end - scene.from) / 1000 });
      console.log(`  ${scene.name}: ${scenes.at(-1).seconds.toFixed(1)} s · ${shots.length} capturas · salto mayor ${Math.max(0, ...gaps)} ms`);
    },
    save() {
      const last = list.at(-1).split("\n")[0]; // ffmpeg ignora la duración del último: se repite
      writeFileSync(join(OUT, "frames.txt"), `${list.join("\n")}\n${last}\n`);
      let at = 0;
      const lines = scenes.map(({ name, seconds }) => `${at.toFixed(1)} – ${(at += seconds).toFixed(1)}  ${name}`);
      writeFileSync(join(OUT, "escaleta.txt"), `${lines.join("\n")}\n`);
      execFileSync(
        "ffmpeg",
        ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", "frames.txt", "-vf", "fps=24,format=yuv444p", "-c:v", "libx264", "-crf", "8", "-preset", "veryfast", "toma.mp4"],
        { cwd: OUT, stdio: "inherit" },
      );
      console.log(`Toma de ${at.toFixed(1)} s en ${join(OUT, "toma.mp4")}`);
    },
  };
}

// Chrome sin ventana no pinta el puntero. Este sigue los movimientos de ratón que recibe la página.
function drawPointer() {
  addEventListener("DOMContentLoaded", () => {
    const pointer = document.createElement("div");
    pointer.setAttribute("aria-hidden", "true");
    pointer.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transform:translate(-50px,-50px)";
    pointer.innerHTML =
      '<svg width="22" height="28" viewBox="0 0 22 28"><path d="M2 2v20l5.2-4.6 3.4 7.8 3.6-1.6-3.4-7.6H18z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.append(pointer);
    addEventListener("mousemove", (e) => (pointer.style.transform = `translate(${e.clientX}px,${e.clientY}px)`), true);
  });
}

// --- Manos ------------------------------------------------------------------------------------

function hands(page) {
  const main = page.getByRole("main");
  const point = async (target) => {
    await target.waitFor({ state: "visible", timeout: 60_000 });
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    await page.mouse.move(box.x + Math.min(box.width / 2, 120), box.y + box.height / 2, { steps: 14 });
    await sleep(220);
  };
  return {
    main,
    button: (key, scope = main) => scope.getByRole("button", { name: t(key), exact: true }),
    link: (key, scope = main) => scope.getByRole("link", { name: t(key), exact: true }),
    // `position`: hay enlaces cuya zona de pulsación es toda la fila; se pulsa donde está el puntero.
    async click(target) {
      await point(target);
      const box = await target.boundingBox();
      await page.mouse.click(box.x + Math.min(box.width / 2, 120), box.y + box.height / 2);
    },
    // Lleva un apartado arriba, con el desplazamiento suave del navegador.
    async show(target, margin = 24) {
      await target.waitFor({ state: "visible", timeout: 60_000 });
      const top = await target.evaluate((el, m) => {
        const box = el.closest("main");
        return box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - m;
      }, margin);
      await main.evaluate((el, y) => el.scrollTo({ top: y, behavior: "smooth" }), top);
      await sleep(700);
    },
    async top() {
      await main.evaluate((el) => el.scrollTo({ top: 0, behavior: "smooth" }));
      await sleep(600);
    },
  };
}

// --- Recorrido --------------------------------------------------------------------------------

async function tour(page, camera) {
  const { main, button, link, click, show, top } = hands(page);
  const nav = page.getByRole("navigation", { name: t("shell.mainNav"), exact: true });
  const heading = (name) => main.getByRole("heading", { name, exact: true });

  // 1 · Inicio
  await heading(t("home.recommended.title")).waitFor();
  await main.getByRole("link", { name: startsWith(t("home.recommended.measure")) }).first().waitFor({ timeout: 60_000 });
  await page.mouse.move(640, 420);
  await sleep(500);
  camera.roll("1 · Inicio");
  await sleep(1700);
  await show(heading(t("home.recommended.title")));
  await sleep(1300);
  await click(link("shell.nav.models", nav));
  await sleep(150);
  await camera.cut();

  // 2 · Ficha de un modelo
  const search = main.getByRole("searchbox", { name: t("models.filter.search") });
  const model = main.getByRole("link", { name: MODEL.name, exact: true });
  await heading(t("models.list.all")).waitFor({ timeout: 60_000 }); // con el catálogo ya calculado
  camera.roll("2 · Buscar el modelo");
  await click(search);
  await search.pressSequentially(MODEL.search, { delay: 55 });
  await show(heading(t("models.list.matches")));
  await sleep(900);
  await click(model);
  await heading(MODEL.name).waitFor();
  await camera.cut();
  const measure = link("common.measure");
  await measure.waitFor({ timeout: 60_000 });
  await heading(t("models.plan.title")).waitFor();
  camera.roll("2 · Ficha del modelo");
  await sleep(1700);
  await show(heading(t("models.plan.title")));
  await sleep(1800);
  await top();
  await click(measure);
  await heading(t("measure.version.title")).waitFor();
  await sleep(300);
  await camera.cut();

  // 3 · Medir
  const several = main.getByRole("radio", { name: t("measure.version.several"), exact: true });
  await several.waitFor({ timeout: 60_000 });
  camera.roll("3 · Elegir qué se mide");
  await sleep(400);
  await click(several);
  await sleep(300);
  const boxes = main.getByRole("group", { name: startsWith(t("measure.version.several")) }).getByRole("checkbox");
  // Primero se marcan las que faltan: con menos de dos, el botón de empezar se para.
  for (const quant of VERSIONS) {
    const box = main.getByRole("checkbox", { name: startsWith(quant) });
    if (!(await box.isChecked())) await click(box);
  }
  for (const box of await boxes.all()) {
    const id = await box.getAttribute("id");
    const label = await main.locator(`label[for="${id}"]`).innerText();
    if ((await box.isChecked()) && !VERSIONS.some((q) => label.startsWith(q))) await click(box);
  }
  // «No hay que descargar el modelo»: si no lo dice, la escena sería una descarga.
  await main.getByText(t("measure.plan.noDownload")).waitFor({ timeout: 10_000 });
  await sleep(1000);
  const start = button("measure.plan.startSeveral");
  if (DRY) {
    await start.waitFor();
    await camera.cut();
    return;
  }
  assertGpuFree();
  const checkGpu = watchGpu();
  await click(start);
  await main.getByText(t("measure.live.starting")).waitFor({ timeout: 60_000 });
  await sleep(900);
  await camera.cut();

  // «A partir de» y no «justo en»: con el equipo cargado, la página se salta preguntas.
  const fromQuestion = (n) => main.getByText(new RegExp(t("measure.live.question", { n: `[${n}-9]`, total: "\\d" })));
  await fromQuestion(2).waitFor({ timeout: 300_000 });
  camera.roll("3 · Medición de la primera versión");
  await sleep(4500);
  await camera.cut();

  // La segunda versión: la primera ya enseña sus cifras.
  await main.getByText(t("measure.live.now")).locator("..").getByText(VERSIONS[1]).waitFor({ timeout: 300_000 });
  await fromQuestion(3).waitFor({ timeout: 300_000 });
  camera.roll("3 · Medición de la segunda versión");
  await sleep(2800);
  await camera.cut();

  const compare = link("measure.done.compare");
  await compare.waitFor({ timeout: 300_000 });
  checkGpu();
  await top();
  // Se sigue con la versión que recomienda la app, no con una decidida de antemano.
  const best = main.getByRole("row").filter({ hasText: t("measure.versions.best") });
  if (!(await best.count())) throw new Error("La app no recomienda ninguna versión: la historia no se sostiene.");
  const row = await best.first().innerText();
  const winner = VERSIONS.find((q) => row.includes(q));
  console.log(`  la app recomienda ${winner}`);
  camera.roll("3 · Conclusión");
  await sleep(3400);
  await click(compare);
  await heading(t("results.compare.verdict")).waitFor();
  await sleep(300);
  await camera.cut();

  // 4 · Comparar
  await heading(t("results.compare.charts")).waitFor();
  await sleep(400);
  camera.roll("4 · Qué gana en qué");
  await sleep(2600);
  await show(heading(t("results.compare.charts")));
  await sleep(2200);
  await show(heading(t("results.compare.tests")));
  await sleep(300);
  await click(main.getByRole("link", { name: startsWith(winner) }));
  await link("results.run.use").waitFor();
  await camera.cut();

  // 5 · Usar
  camera.roll("5 · Cargar el modelo");
  await sleep(700);
  await click(link("results.run.use"));
  const load = button("use.load.start");
  await load.waitFor();
  await main.getByText(t("use.load.ready")).waitFor({ timeout: 30_000 });
  await sleep(400);
  assertGpuFree();
  await click(load);
  await main.getByText(t("use.loading.start")).waitFor({ timeout: 60_000 });
  await sleep(600);
  await camera.cut();

  const message = main.getByRole("textbox", { name: t("use.chat.message") });
  await message.waitFor({ timeout: 180_000 });
  await sleep(300);
  camera.roll("5 · Conversar");
  await sleep(200);
  await click(main.getByRole("button", { name: t("use.chat.ideas.explain"), exact: true }));
  await sleep(300);
  await click(button("use.chat.send"));
  await button("use.chat.stop").waitFor({ state: "detached", timeout: 120_000 }).catch(() => {});
  await button("use.chat.send").waitFor({ timeout: 120_000 });
  await sleep(2600);
  await top();
  await click(link("use.tab.connect"));
  await heading(t("use.connect.api.title")).waitFor();
  await sleep(300);
  await camera.cut();

  camera.roll("5 · Conectar otras apps");
  await show(heading(t("use.connect.api.title")));
  await sleep(2600);
  // Sin subir más: en el navegador, la configuración de MCP lleva una ruta de ejemplo. La de
  // verdad solo la sabe la app instalada.
  await show(heading(t("use.connect.mcp.title")), 390);
  await sleep(2000);
  await camera.cut();
}

// --- Principal --------------------------------------------------------------------------------

if (!DRY) {
  assertGpuFree();
  await warnIfBusy();
}
mkdirSync(OUT, { recursive: true });
// Lo de la vez anterior se quita ya: si esta falla, no puede pasar por la nueva.
for (const file of ["toma.mp4", "escaleta.txt", "frames.txt", "fallo.png"]) rmSync(join(OUT, file), { force: true });
// Ctrl+C lo atiende `release`: Playwright cerraría el proceso sin esperar a soltar la GPU.
const browser = await chromium.launch({ channel: "chrome", handleSIGINT: false, args: ["--force-color-profile=srgb"] });
const problems = [];
let sweepId = null;
const release = async () => {
  if (DRY) return;
  try {
    await releaseGpu(sweepId);
  } catch (e) {
    console.error(`La GPU puede haber quedado ocupada. Compruébalo a mano: ${e.message}`);
    process.exitCode = 1;
  }
};
process.once("SIGINT", () => release().finally(() => process.exit(130)));
try {
  const context = await browser.newContext({ viewport: SIZE, deviceScaleFactor: 1, colorScheme: THEME, locale: LANG });
  const page = await context.newPage();
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("response", async (r) => {
    if (r.request().method() === "POST" && new URL(r.url()).pathname === "/api/benchmark/sweep" && r.ok()) sweepId = (await r.json()).sweep_id;
  });
  await page.addInitScript((lang) => localStorage.setItem("inferbench:lang", lang), LANG);
  await page.addInitScript(drawPointer);
  await page.goto(FE);
  const camera = await openCamera(page);
  try {
    await tour(page, camera);
  } catch (e) {
    await camera.abort();
    await page.screenshot({ path: join(OUT, "fallo.png") }).catch(() => {});
    throw e;
  }
  camera.save();
  if (DRY) console.log("Era un ensayo (IB_DRY=1): no hay ninguna medición.");
} finally {
  await release();
  await browser.close();
}
if (problems.length) {
  console.error(`Errores en la consola:\n${problems.join("\n")}`);
  process.exitCode = 1;
}
