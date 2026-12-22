// Proceso principal de Electron — ventana única + sidecar del backend Python.
import { app, BrowserWindow, dialog, shell } from "electron";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  classifyBackend,
  isAppUrl,
  isOtherVersion,
  isWebUrl,
  pendingWork,
} from "./lib/backend.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDev = !app.isPackaged;

// El nombre de la app lo fija `productName` en el package.json del frontend; Electron lo
// lee al arrancar, antes de resolver ninguna ruta. Esto es el cinturón: sin nombre correcto,
// userData caía en %APPDATA%\inferbench-frontend\ (el `name` interno del paquete) mientras
// el backend usa %APPDATA%\InferBench\ para sus cachés — dos carpetas para la misma app.
// `sessionData` se resuelve MUY pronto, así que lo realineamos explícitamente.
app.setName("InferBench");
app.setPath("sessionData", app.getPath("userData"));

// Icono de marca (Fervon). Lo genera `scripts/make-icons.mjs` desde el SVG del favicon.
// Vive bajo electron/ porque `build/` es buildResources y no entra en el paquete. En
// Windows el .ico ya va incrustado en el exe; esto cubre la ventana en dev y en Linux.
const WINDOW_ICON = path.join(__dirname, "icon-256.png");

const BACKEND_URL = "http://127.0.0.1:7777";
const APP_URL = isDev
  ? "http://localhost:5173"
  : pathToFileURL(path.join(__dirname, "..", "dist", "index.html")).href;

const SIDECAR_PATH = path.join(
  process.resourcesPath,
  "sidecar",
  process.platform === "win32" ? "inferbench-backend.exe" : "inferbench-backend"
);

let backendProcess = null;
let backendLogStream = null;

/** Fichero de log del sidecar, dentro de userData (se puede abrir desde el explorador). */
function backendLogPath() {
  const dir = path.join(app.getPath("userData"), "logs");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "backend.log");
}

/**
 * ¿Hay ya un backend de InferBench sano en el :7777?
 *
 * Pasa más de lo que parece: si la app se cierra a la fuerza (cuelgue, matar el proceso,
 * apagón del explorador) el `before-quit` no corre, el sidecar sobrevive y se queda con el
 * puerto. Medido: tras un `Stop-Process -Force` sobre la app, el hijo de PyInstaller sigue
 * escuchando. Si arrancásemos otro a ciegas, el nuevo moriría con un error de bind que el
 * usuario no ve. Reusar el que ya está es lo correcto y además hace el arranque instantáneo.
 */
async function probeBackend(timeoutMs = 1500) {
  try {
    const resp = await fetch(`${BACKEND_URL}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await resp.json().catch(() => null);
    return classifyBackend({ ok: resp.ok, body });
  } catch (error) {
    return classifyBackend({ error });
  }
}

/** Lo que hay en el puerto, dando margen a un backend ocupado que tarda en contestar. */
async function whoHasThePort() {
  let found = await probeBackend();
  for (let i = 0; i < 4 && found.kind === "unresponsive"; i++) found = await probeBackend(3000);
  return found;
}

let _avisadoVersion = false;
let _avisadoPuerto = false;

async function startBackendSidecar() {
  if (isDev || _cerrando || backendProcess) return; // En dev el usuario lanza uvicorn a mano

  const found = await whoHasThePort();
  if (_cerrando || backendProcess) return;

  if (found.kind === "ours") {
    fs.appendFileSync(
      backendLogPath(),
      `\n=== ${new Date().toISOString()} · ya había un backend ${found.version} en :7777, lo reuso ===\n`
    );
    marcarSidecarSano();
    vigilarBackendAjeno();
    if (isOtherVersion(found.version, app.getVersion()) && !_avisadoVersion) {
      _avisadoVersion = true;
      dialog.showMessageBox({
        type: "warning",
        title: "InferBench",
        message: "Ya había otra versión del backend de InferBench en marcha",
        detail:
          `En el puerto 7777 responde la versión ${found.version} y esta app es la ` +
          `${app.getVersion()}. Se usará esa, pero puede que algo no funcione bien.\n\n` +
          "Para usar la tuya, cierra el otro backend (o la otra copia de InferBench): " +
          "esta app arrancará el suyo sola.",
      });
    }
    return;
  }

  if (found.kind !== "free") {
    // Sin el puerto, el sidecar moriría al arrancar cinco veces seguidas y el aviso final
    // hablaría de un backend caído, no de la causa.
    if (!_avisadoPuerto) {
      _avisadoPuerto = true;
      dialog.showErrorBox(
        "El puerto 7777 está ocupado",
        "InferBench necesita el puerto 7777 y lo está usando otro programa" +
          (found.kind === "unresponsive" ? " que no contesta" : "") +
          ".\n\nCiérralo e InferBench se conectará solo." +
          (process.platform === "win32"
            ? " Para saber cuál es, en PowerShell:\n" +
              "Get-Process -Id (Get-NetTCPConnection -LocalPort 7777 -State Listen).OwningProcess"
            : "")
      );
    }
    vigilarBackendAjeno();
    return;
  }
  _avisadoPuerto = false;

  const exePath = SIDECAR_PATH;

  // En una app empaquetada de Windows NO hay consola: heredar stdio manda la salida del
  // backend a ninguna parte y deja un arranque fallido sin rastro. La volcamos a un fichero.
  const logFile = backendLogPath();
  backendLogStream = fs.createWriteStream(logFile, { flags: "a" });
  backendLogStream.write(`\n=== arranque ${new Date().toISOString()} · ${exePath} ===\n`);

  backendProcess = spawn(exePath, [], {
    stdio: ["ignore", "pipe", "pipe"],
    // El backend lee INFERBENCH_PORT (ver backend/main.py). Antes se pasaba
    // INFERBENCH_BACKEND_PORT, que no lo lee nadie.
    env: { ...process.env, INFERBENCH_PORT: "7777" },
    windowsHide: true,
  });
  backendProcess.stdout?.pipe(backendLogStream);
  backendProcess.stderr?.pipe(backendLogStream);

  // Cuando de verdad responde, la cuenta de reintentos vuelve a cero: así un fallo
  // aislado dentro de un mes no arrastra los intentos gastados hoy.
  esperarSidecarSano();

  // Sin este manejador, un ENOENT (sidecar ausente en el paquete) emite 'error' sin
  // escuchador y tumba el proceso principal: la app "no abre" y el usuario no sabe por qué.
  const proc = backendProcess;
  proc.on("error", (err) => {
    backendLogStream?.write(`[sidecar] fallo al arrancar: ${err.message}\n`);
    if (backendProcess === proc) backendProcess = null;
    dialog.showErrorBox(
      "InferBench no pudo arrancar su backend",
      `No se pudo ejecutar el sidecar:\n${exePath}\n\n${err.message}\n\n` +
        `Detalle en:\n${logFile}`
    );
  });

  proc.on("exit", (code, signal) => {
    backendLogStream?.write(`[sidecar] terminó code=${code} signal=${signal}\n`);
    if (backendProcess === proc) backendProcess = null;
    programarReintento(`code=${code} signal=${signal}`);
  });
}

// Un backend que no hemos lanzado nosotros no emite `exit`: hay que preguntar. En cuanto el
// puerto queda libre de verdad (dos veces seguidas), se arranca el propio.
let _vigilante = null;
function vigilarBackendAjeno() {
  if (_vigilante) return;
  let libres = 0;
  _vigilante = setInterval(async () => {
    const { kind } = await probeBackend();
    if (!_vigilante || _cerrando) return;
    libres = kind === "free" ? libres + 1 : 0;
    if (libres < 2) return;
    dejarDeVigilar();
    startBackendSidecar().catch(() => {});
  }, 3000);
}
function dejarDeVigilar() {
  clearInterval(_vigilante);
  _vigilante = null;
}

// Reintento del sidecar.
//
// MEDIDO: si el sidecar muere con la ventana abierta (lo mató alguien, se cayó, el puerto
// se le fue), Electron seguía vivo SIN backend y la UI se quedaba en "offline" para
// siempre. La única salida era cerrar y reabrir la app — y `main.js` solo lo lanzaba en
// `whenReady`, así que nadie lo reintentaba. El `exit` ya se escuchaba: solo se logueaba.
//
// Backoff creciente para no machacar si el fallo es permanente (p.ej. el exe no existe),
// y tope de intentos con aviso claro en vez de reintentar en bucle callado.
const _MAX_REINTENTOS = 5;
let _reintentos = 0;
let _reintentoEnCurso = null;
let _cerrando = false;

function programarReintento(motivo) {
  if (isDev || _cerrando || _reintentoEnCurso) return;
  if (_reintentos >= _MAX_REINTENTOS) {
    dialog.showErrorBox(
      "InferBench perdió su backend",
      `El proceso del backend se cerró (${motivo}) y no se pudo recuperar tras ` +
        `${_MAX_REINTENTOS} intentos.\n\nCierra y vuelve a abrir InferBench.\n\n` +
        `Detalle en:\n${backendLogPath()}`
    );
    return;
  }
  _reintentos += 1;
  const espera = Math.min(1000 * 2 ** (_reintentos - 1), 15000);
  _reintentoEnCurso = setTimeout(() => {
    _reintentoEnCurso = null;
    if (_cerrando) return;
    startBackendSidecar().catch(() => {});
  }, espera);
}

/** Un arranque con éxito borra la cuenta: fallos futuros vuelven a tener sus 5 intentos. */
function marcarSidecarSano() {
  _reintentos = 0;
}

/** Sondea el :7777 hasta que conteste (o se rinde) para dar por bueno el arranque. */
async function esperarSidecarSano(intentos = 20) {
  for (let i = 0; i < intentos; i++) {
    if (_cerrando) return;
    if ((await probeBackend()).kind === "ours") {
      marcarSidecarSano();
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// Tope de la parada ordenada: parar un contenedor de Docker puede llevar unos 10 s.
const SHUTDOWN_MS = 12000;
let _parada = null;

/**
 * Pide al backend que pare motores y contenedores, y después lo mata. Matarlo sin avisar se
 * lleva por delante a llama-server, pero no a los contenedores, que seguirían con la VRAM.
 * Un backend que no es nuestro no se toca.
 */
function shutdownBackend() {
  _cerrando = true;
  _parada ??= (async () => {
    if (backendProcess) {
      await fetch(`${BACKEND_URL}/api/system/shutdown`, {
        method: "POST",
        signal: AbortSignal.timeout(SHUTDOWN_MS),
      }).catch(() => {}); // sin esa ruta, colgado o ya muerto: se mata igual
    }
    killBackendSidecar();
  })();
  return _parada;
}

function killBackendSidecar() {
  // A partir de aquí el sidecar muere a propósito: que el `exit` NO dispare un reintento
  // (si no, cerrar la app relanzaría el backend que acabamos de matar).
  _cerrando = true;
  dejarDeVigilar();
  if (_reintentoEnCurso) {
    clearTimeout(_reintentoEnCurso);
    _reintentoEnCurso = null;
  }
  const proc = backendProcess;
  backendProcess = null;
  if (proc) {
    // `kill()` en Windows mata SOLO el proceso raíz. El exe de PyInstaller (onefile)
    // arranca un hijo con el intérprete real, que sobrevive y sigue ocupando el :7777.
    // `taskkill /T` se lleva el árbol entero.
    //
    // spawnSync, no spawn: con el apagado de Windows no hay tiempo para trabajo asíncrono.
    // Con la versión asíncrona Electron se moría antes de que el taskkill llegase a
    // ejecutarse y el backend quedaba huérfano igual — MEDIDO: cerrando la ventana con
    // CloseMainWindow, el proceso de Electron desaparecía y `inferbench-backend` seguía
    // sirviendo el :7777.
    if (process.platform === "win32" && proc.pid) {
      const res = spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      if (res.error || res.status !== 0) proc.kill();
    } else {
      proc.kill();
    }
  }
  backendLogStream?.end();
  backendLogStream = null;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    backgroundColor: "#0E0B0A", // Fervon carbon — mismo fondo que la UI, sin flash frío al abrir
    icon: fs.existsSync(WINDOW_ICON) ? WINDOW_ICON : undefined,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      // En desarrollo no hay programa instalado al que apuntar.
      additionalArguments: isDev ? [] : [`--inferbench-backend=${SIDECAR_PATH}`],
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Evita el destello de ventana vacía: la mostramos cuando ya hay algo pintado.
  win.once("ready-to-show", () => win.show());

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  // La ventana tiene acceso a la API local: no debe acabar enseñando otra página.
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url, APP_URL)) event.preventDefault();
  });

  win.on("close", (event) => {
    if (_cierreConfirmado || !backendProcess) return;
    event.preventDefault();
    confirmarCierre(win);
  });
  // Windows se apaga o cierra sesión: no hay tiempo para preguntar ni para esperar.
  win.on("session-end", killBackendSidecar);

  win.loadURL(APP_URL);
  return win;
}

let _cierreConfirmado = false;
let _preguntando = false;
let _saliendo = false; // el cierre viene de «salir de la app», no de cerrar la ventana

/** Cerrar la ventana para el backend: si hay trabajo a medias, se pregunta antes. */
async function confirmarCierre(win) {
  if (_preguntando) return;
  _preguntando = true;
  try {
    const modules = await fetch(`${BACKEND_URL}/api/modules`, {
      signal: AbortSignal.timeout(2000),
    })
      .then((r) => r.json())
      .catch(() => null);
    const work = pendingWork(modules);
    if (work.length) {
      const { response } = await dialog.showMessageBox(win, {
        type: "question",
        title: "InferBench",
        message: `Hay ${work.join(" y ")}`,
        detail: "Si cierras InferBench se detendrá y se perderá lo que no haya terminado.",
        buttons: ["Seguir aquí", "Cerrar igualmente"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response === 0) {
        _saliendo = false;
        return;
      }
    }
    _cierreConfirmado = true;
    if (_saliendo) app.quit();
    else if (!win.isDestroyed()) win.close();
  } finally {
    _preguntando = false;
  }
}

// Instancia única: un segundo doble-click sobre el acceso directo levantaría OTRO sidecar
// peleando por el :7777. En vez de eso, traemos al frente la ventana que ya existe.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    } else if (_cerrando && process.platform !== "darwin") {
      app.relaunch(); // la han abierto mientras terminaba de cerrarse
    }
  });

  app.whenReady().then(() => {
    // Sin await a propósito: la ventana debe aparecer YA. El backend tarda unos segundos
    // en desempaquetarse (PyInstaller onefile) y la UI ya sabe pintar "conectando" y
    // reintentar el health por su cuenta.
    startBackendSidecar().catch((err) => {
      dialog.showErrorBox("InferBench no pudo arrancar su backend", String(err));
    });
    createWindow();
  });

  app.on("window-all-closed", () => {
    if (process.platform === "darwin") shutdownBackend(); // la app sigue en el Dock
    else app.quit();
  });

  app.on("before-quit", () => {
    _saliendo = true;
  });

  // Con las ventanas ya cerradas: se retiene la salida hasta que el backend haya parado.
  let parado = false;
  app.on("will-quit", (event) => {
    if (parado) return;
    event.preventDefault();
    shutdownBackend().finally(() => {
      parado = true;
      app.quit();
    });
  });

  // macOS: al cerrar la ventana se paró el backend; al volver desde el Dock hace falta otro.
  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length > 0) return;
    createWindow();
    await _parada;
    _parada = null;
    _cerrando = false;
    _saliendo = false;
    _cierreConfirmado = false;
    _reintentos = 0;
    startBackendSidecar().catch(() => {});
  });
}
