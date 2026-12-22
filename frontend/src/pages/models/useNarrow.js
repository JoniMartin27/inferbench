// Ventana estrecha: las tablas juntan columnas bajo el nombre para que «Medir» no quede fuera.
import { useSyncExternalStore } from "react";

const query = window.matchMedia("(max-width: 639px)");
const subscribe = (notify) => {
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
};

export const useNarrow = () => useSyncExternalStore(subscribe, () => query.matches);
