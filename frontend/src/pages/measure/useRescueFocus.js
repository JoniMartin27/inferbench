// Cuando `state` cambia y el botón que tenía el foco ha desaparecido o se ha apagado, lleva el
// foco a `ref`: si no, quien usa teclado vuelve al principio de la página.
import { useEffect, useRef } from "react";

export function useRescueFocus(ref, state) {
  const before = useRef(state);
  useEffect(() => {
    if (before.current !== state && document.activeElement === document.body) ref.current?.focus();
    before.current = state;
  }, [ref, state]);
}
