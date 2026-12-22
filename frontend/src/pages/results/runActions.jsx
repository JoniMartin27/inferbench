// Lo que se puede hacer con una o varias pruebas: exportar, borrar y detener.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Download, Square } from "lucide-react";
import { api } from "../../api/client.js";
import { useT } from "../../i18n/index.jsx";
import { exportRunsCsv, exportRunsJson } from "../../lib/exportResults.js";
import { withoutSecrets } from "../../lib/runSummary.js";
import { keys } from "../../state/queries.js";
import { Button, useConfirm, useToast } from "../../ui/index.js";

const EXPORTS = { csv: exportRunsCsv, json: exportRunsJson };

// ids: pruebas que se exportan, juntas en un fichero.
export function ExportButtons({ ids, size = "sm", disabled }) {
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const run = async (format) => {
    setBusy(format);
    try {
      const data = (await api.compareRuns(ids)).map(withoutSecrets);
      // Nombres y forma de siempre: hay hojas de cálculo hechas sobre ellos.
      const ok =
        data.length === 1
          ? EXPORTS[format](data[0], `inferbench-${data[0].run.id}`)
          : data.length > 1 && EXPORTS[format](data, "inferbench-comparison");
      if (ok) toast.ok(t("results.export.done", { format: format.toUpperCase() }));
      else toast.error(t("results.export.failed"));
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };
  return Object.keys(EXPORTS).map((format) => (
    <Button
      key={format}
      size={size}
      icon={Download}
      loading={busy === format}
      disabled={disabled || !!busy}
      onClick={() => run(format)}
    >
      {t(`results.export.${format}`)}
    </Button>
  ));
}

// const remove = useRemoveRuns(); if (await remove(ids)) … → ids borrados, o null si se cancela.
export function useRemoveRuns() {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const client = useQueryClient();
  return async (ids) => {
    const n = ids.length;
    const sure = await confirm({
      title: t("results.remove.title", { n }),
      body: t("results.remove.body"),
      action: t("results.remove.confirm", { n }),
      danger: true,
    });
    if (!sure) return null;
    const removed = [];
    let error = null;
    for (const id of ids) {
      try {
        await api.deleteRun(id);
        removed.push(id);
      } catch (e) {
        // Ya no estaba: para quien borra es lo mismo.
        if (e.status === 404) removed.push(id);
        else error = e;
      }
    }
    client.setQueryData(keys.history, (rows) => rows?.filter((r) => !removed.includes(r.id)));
    client.invalidateQueries({ queryKey: keys.history, exact: true });
    if (removed.length) toast.ok(t("results.remove.done", { n: removed.length }));
    if (error) toast.error(n > 1 ? t("results.remove.failed", { n: n - removed.length }) : error);
    return removed;
  };
}

// inSweep: es una versión de una comparación; las demás siguen.
export function StopButton({ id, inSweep }) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const stop = async () => {
    const sure = await confirm({
      title: t("results.stop.title"),
      body: t(inSweep ? "results.stop.bodySweep" : "results.stop.body"),
      action: t("results.stop.confirm"),
      danger: true,
    });
    if (!sure) return;
    setBusy(true);
    try {
      await api.stopBenchmark(id);
      toast.ok(t("results.stop.done"));
    } catch (e) {
      if (e.status !== 404) toast.error(e); // ya había terminado
    } finally {
      setBusy(false);
      client.invalidateQueries({ queryKey: keys.history });
    }
  };
  return (
    <Button size="sm" icon={Square} loading={busy} onClick={stop}>
      {t("common.stop")}
    </Button>
  );
}
