import { useEffect, useRef } from "react";

const GAP = 12;

/*
  Para una barra pegada abajo dentro de <main>: al recorrer la página con el teclado, lo que
  recibe el foco no se queda debajo de ella. (`scroll-padding` también movería la página al
  enfocar los botones de la propia barra.)
*/
export function useStickyBar() {
  const bar = useRef(null);
  useEffect(() => {
    const main = bar.current?.closest("main");
    if (!main) return undefined;
    const reveal = ({ target }) => {
      // Después de que el navegador haya hecho su propio desplazamiento.
      requestAnimationFrame(() => {
        if (!bar.current || bar.current.contains(target) || !target.matches?.(":focus-visible")) return;
        const box = target.getBoundingClientRect();
        const hidden = box.bottom + GAP - bar.current.getBoundingClientRect().top;
        const room = box.top - GAP - main.getBoundingClientRect().top; // sin esconder su principio
        const move = Math.min(hidden, room);
        if (move > 0) main.scrollTop += move;
      });
    };
    main.addEventListener("focusin", reveal);
    return () => main.removeEventListener("focusin", reveal);
  }, []);
  return bar;
}
