import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// La CSP va en un <meta> porque la app instalada se carga por file://, sin cabeceras. En
// desarrollo Vite inyecta un script en línea (React Refresh) y abre un websocket.
export function contentSecurityPolicy(dev) {
  const api = "http://localhost:7777 http://127.0.0.1:7777";
  return [
    "default-src 'self'",
    `script-src 'self'${dev ? " 'unsafe-inline'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${api}${dev ? " ws://localhost:*" : ""}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

const csp = () => ({
  name: "inferbench-csp",
  transformIndexHtml: (_html, ctx) => [
    {
      tag: "meta",
      attrs: {
        "http-equiv": "Content-Security-Policy",
        content: contentSecurityPolicy(!!ctx.server),
      },
      injectTo: "head-prepend",
    },
  ],
});

// `vite --mode proxy`: la interfaz habla con un backend en otro puerto (INFERBENCH_PORT, 7790
// por defecto) a través de Vite. Sirve para desarrollar sin pisar la app instalada, que ocupa
// el 7777, y evita ampliar el CORS del backend.
export default defineConfig(({ mode }) => {
  const viaProxy = mode === "proxy";
  const target = `http://127.0.0.1:${process.env.INFERBENCH_PORT || 7790}`;
  return {
    plugins: [react(), csp()],
    base: "./",
    define: viaProxy ? { "import.meta.env.VITE_API_BASE": JSON.stringify("") } : {},
    server: viaProxy
      ? { port: Number(process.env.VITE_PORT) || 5180, strictPort: true, proxy: { "/api": target } }
      : { port: 5173, strictPort: true },
    build: {
      outDir: "dist",
      emptyOutDir: true,
    },
  };
});
