// Rutas escritas a mano y la lista de carpetas de modelos (el backend la recibe entera).

// «Copiar como ruta de acceso» de Windows pega la ruta entre comillas.
export const cleanPath = (text) =>
  String(text || "")
    .trim()
    .replace(/^"(.*)"$/, "$1")
    .trim();

export const isAbsolutePath = (path) => /^([a-z]:[\\/]|\\\\|\/)/i.test(path);

// El backend devuelve la ruta a su manera (barras, barra final): se comparan normalizadas.
const normal = (path) => {
  const p = String(path).replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-z]:/i.test(p) || p.startsWith("//") ? p.toLowerCase() : p;
};
export const sameFolder = (a, b) => normal(a) === normal(b);

export const hasFolder = (list, path) => list.some((d) => sameFolder(d, path));
export const withoutFolder = (list, path) => list.filter((d) => !sameFolder(d, path));

// Lo enviado que el backend no ha aceptado porque no existe.
export const rejectedFolders = (sent, saved) => sent.filter((d) => !hasFolder(saved, d));
