// Lo que se copia para conectar otras apps: ejemplos de la API y configuración MCP. Puro.

export const DEFAULT_BACKEND = "http://127.0.0.1:7777";
// Con la barra final: sin ella el backend redirige, y no todas las apps siguen la redirección.
export const mcpUrl = (base) => `${base || DEFAULT_BACKEND}/mcp/`;

// Herramientas de backend/mcp_server.py (connect.test.js comprueba que son las mismas).
export const MCP_TOOLS = [
  "get_hardware",
  "list_models",
  "recommend_models",
  "serve_model",
  "serve_status",
  "chat",
  "generate_image",
  "stop_model",
];

// `command`: { command, args } que da la app de escritorio; en el navegador no se conoce la
// ruta del programa y se pone `placeholder`.
export function mcpConfig(command, placeholder) {
  const { command: program = placeholder, args = ["--mcp"] } = command ?? {};
  return JSON.stringify({ mcpServers: { inferbench: { command: program, args } } }, null, 2);
}

// Comilla simple dentro de cada lenguaje.
const inPowerShell = (s) => s.replace(/'/g, "''");
const inShell = (s) => s.replace(/'/g, "'\\''");

export const EXAMPLE_LANGS = ["powershell", "curl", "python"];

// Peticiones de ejemplo que funcionan tal cual con el modelo cargado.
export function chatExamples({ endpoint, model, question }) {
  const url = `${endpoint}/chat/completions`;
  const body = JSON.stringify({ model, messages: [{ role: "user", content: question }] }, null, 2);
  return {
    powershell: [
      `$body = '${inPowerShell(body)}'`,
      // PowerShell 5.1 envía el texto en Latin-1 si no se le da ya en UTF-8.
      "$utf8 = [Text.Encoding]::UTF8.GetBytes($body)",
      `$r = Invoke-RestMethod -Method Post -Uri "${url}" -ContentType "application/json" -Body $utf8`,
      "$r.choices[0].message.content",
    ].join("\n"),
    curl: [`curl ${url} \\`, `  -H "Content-Type: application/json" \\`, `  -d '${inShell(body)}'`].join("\n"),
    python: [
      "# pip install openai",
      "from openai import OpenAI",
      "",
      `client = OpenAI(base_url="${endpoint}", api_key="local")`,
      "answer = client.chat.completions.create(",
      `    model=${JSON.stringify(model)},`,
      `    messages=[{"role": "user", "content": ${JSON.stringify(question)}}],`,
      ")",
      "print(answer.choices[0].message.content)",
    ].join("\n"),
  };
}
