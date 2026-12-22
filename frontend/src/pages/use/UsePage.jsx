import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { useT } from "../../i18n/index.jsx";
import { useServe } from "../../state/serve.js";
import { ErrorState, Loading } from "../../ui/index.js";
import { Chat } from "./Chat.jsx";
import { ImageStudio } from "./ImageStudio.jsx";
import { LoadFailed, LoadedBar, LoadingPanel } from "./LoadStatus.jsx";
import { LoadPanel } from "./LoadPanel.jsx";
import { UseFrame } from "./UseFrame.jsx";

// «Usar este modelo» desde otra página llega como ?model=&quant=. Rellena el formulario y se va
// de la dirección: al recargar no debe volver a proponerlo. Nunca carga solo.
function usePreset() {
  const [params, setParams] = useSearchParams();
  const [preset, setPreset] = useState(null);
  const model = params.get("model");
  const quant = params.get("quant");
  useEffect(() => {
    if (!model) return;
    setPreset({ model, quant: quant ?? "" });
    setParams({}, { replace: true });
  }, [model, quant, setParams]);
  return [preset, () => setPreset(null)];
}

// Al cargar, cancelar o cambiar, el botón pulsado desaparece con su panel: el foco pasa a lo que
// lo sustituye (el mensaje, si ya se puede escribir). Si está en otro sitio no se toca.
function useKeepFocus(view) {
  const box = useRef(null);
  const previous = useRef(view);
  useEffect(() => {
    if (previous.current && previous.current !== view && [document.body, box.current].includes(document.activeElement)) {
      (box.current.querySelector("[data-first]") ?? box.current).focus({ preventScroll: true });
    }
    previous.current = view;
  }, [view]);
  return box;
}

export default function UsePage() {
  const t = useT();
  const { status, isPending, error, loading, ready, load } = useServe();
  const [preset, clearPreset] = usePreset();
  const [changing, setChanging] = useState(false);
  const close = () => {
    setChanging(false);
    clearPreset();
  };

  // Si llega pidiendo el que ya está cargado, no hay nada que cambiar.
  const other = preset && (preset.model !== status?.model_id || (preset.quant && preset.quant !== status?.quant));
  const open = changing || !!other;
  const box = useKeepFocus(!status ? "" : ready ? (open ? "change" : "use") : loading ? "loading" : "load");

  let body;
  if (!status) body = isPending && !error ? <Loading /> : <ErrorState error={error} />;
  else if (loading) body = <LoadingPanel status={status} />;
  else if (ready) {
    body = (
      <>
        <LoadedBar status={status} onChange={open ? null : () => setChanging(true)} />
        {open ? (
          <LoadPanel
            title={t("use.load.changeTitle")}
            note={t("use.load.changeNote")}
            preset={other ? preset : null}
            replacing
            onCancel={close}
            onDone={close}
          />
        ) : status.modality === "image" ? (
          <ImageStudio status={status} />
        ) : (
          <Chat status={status} />
        )}
      </>
    );
  } else {
    const failed = status.phase === "error" && status.model_id && !/cancelled/i.test(status.message);
    // El que ha fallado se propone otra vez, para cambiarle la versión.
    const retry = { model_id: status.model_id, engine: status.engine, quant: status.modality === "image" ? null : status.quant };
    body = (
      <>
        {failed && <LoadFailed status={status} onRetry={() => load(retry)} />}
        <LoadPanel
          title={t(failed ? "use.load.other" : "use.load.title")}
          preset={preset ?? (failed ? { model: status.model_id, quant: "" } : null)}
          onDone={clearPreset}
        />
      </>
    );
  }
  return (
    <UseFrame>
      <div ref={box} tabIndex={-1} className="flex flex-col gap-8 outline-none">
        {body}
      </div>
    </UseFrame>
  );
}
