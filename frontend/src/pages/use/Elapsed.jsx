import { useEffect, useState } from "react";
import { useT } from "../../i18n/index.jsx";

// Segundos de espera. Sin respuesta por partes es lo único que dice que sigue en marcha. Oculto
// al lector de pantalla, que lo leería cada segundo.
export function Elapsed({ since }) {
  const t = useT();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span aria-hidden className="tabular">
      {t("use.chat.seconds", { n: Math.max(0, Math.round((now - since) / 1000)) })}
    </span>
  );
}
