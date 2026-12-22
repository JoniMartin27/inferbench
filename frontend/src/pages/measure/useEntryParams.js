// Lo que otra página pide en la dirección (/measure?model=…, ?local=…, ?repeat=…): se aplica
// una vez y se limpia, para que recargar no deshaga lo que se cambie después.
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "../../api/client.js";
import { EMPTY_MEASURE, applyParams, repeatForm } from "../../lib/measureForm.js";
import { parseRun } from "../../lib/runs.js";

// repeat: null | { loading } | { error } | { run, exact }
export function useEntryParams(setForm, models) {
  const [params, setParams] = useSearchParams();
  const [repeat, setRepeat] = useState(null);
  const latest = useRef(models);
  latest.current = models;

  useEffect(() => {
    if (!params.size) return;
    const { repeat: runId, ...rest } = Object.fromEntries(params);
    setParams({}, { replace: true });
    if (!runId) {
      setForm((form) => applyParams(form, rest));
      return;
    }
    setRepeat({ loading: true });
    api
      .run(runId)
      .then((detail) => {
        const run = parseRun(detail.run);
        const form = repeatForm({ engine: run.engine, ...run.opts }, { catalog: latest.current });
        // `versions` llega al repetir una comparación: la prueba guardada solo sabe de la suya.
        setForm(applyParams(form, { engine: form.engine, versions: rest.versions }));
        setRepeat({ run, exact: false });
      })
      .catch((error) => setRepeat({ error }));
  }, [params, setParams, setForm]);

  const makeExact = useCallback(() => {
    setForm((form) => ({
      ...form,
      options: repeatForm({ engine: repeat.run.engine, ...repeat.run.opts }, { exact: true }).options,
    }));
    setRepeat((r) => ({ ...r, exact: true }));
  }, [repeat, setForm]);

  const reset = useCallback(() => {
    setForm(EMPTY_MEASURE);
    setRepeat(null);
  }, [setForm]);

  return { repeat, makeExact, reset };
}
