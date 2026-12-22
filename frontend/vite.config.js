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
    `connect-src 'self' ${api}${dev ? " ws://localhost:5173" : ""}`,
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

export default defineConfig({
  plugins: [react(), csp()],
  base: "./",
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
