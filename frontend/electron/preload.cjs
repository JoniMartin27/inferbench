// Lo único que la interfaz no puede saber por HTTP: dónde está instalado el programa, para dar
// la configuración de MCP lista para pegar. main.js lo pasa en `additionalArguments`.
const { contextBridge } = require("electron");

const FLAG = "--inferbench-backend=";
const command = process.argv.find((arg) => arg.startsWith(FLAG))?.slice(FLAG.length);

contextBridge.exposeInMainWorld("inferbench", {
  mcpCommand: command ? { command, args: ["--mcp"] } : null,
});
