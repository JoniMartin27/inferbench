// Con qué se midió: configuración legible y equipo.
import { QuantName, useEngineName } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { COMPRESSION_KV } from "../../lib/benchmarkConfig.js";
import { kvLabel } from "../../lib/exportResults.js";
import { NO_DATA, formatGb, formatNumber } from "../../lib/format.js";
import { Disclosure, Facts, Mono, Section, Term } from "../../ui/index.js";

// Lo que ya se enseña con su nombre no se repite en «todas las opciones».
const SHOWN = ["contextLen", "kvCacheK", "kvCacheV", "kvCache", "nkvo", "ngl", "nglMode"];

// El mismo nombre que al elegirla en Medir, con su tipo técnico.
const KV_LEVEL = Object.fromEntries(
  ["quality", "balanced", "compressed", "aggressive"].map((id) => [kvLabel({ engine_opts: { kvCacheK: COMPRESSION_KV[id].kvK, kvCacheV: COMPRESSION_KV[id].kvV } }), id]),
);
export function kvText(kv, t) {
  if (!kv) return t("common.auto");
  if (kv === "f16") return t("results.config.kvNone");
  return KV_LEVEL[kv] ? `${t(`measure.kv.${KV_LEVEL[kv]}.label`)} (${kv})` : t("results.config.kvSome", { type: kv });
}

export function RunConfig({ summary, cloud }) {
  const { t, lang } = useI18n();
  const engineName = useEngineName();
  const { opts, hardware } = summary;
  const engineOpts = opts.engine_opts ?? {};
  const yesNo = (v) => (typeof v === "boolean" ? t(v ? "common.yes" : "common.no") : String(v));
  const context = engineOpts.contextLen ?? opts.context_len;
  const kv = kvLabel(opts);
  const rest = Object.entries(engineOpts).filter(([k, v]) => !SHOWN.includes(k) && v != null && typeof v !== "object");
  // Una opción que la app ya no conoce se enseña con su nombre interno.
  const optionName = (key) => {
    const label = t(`options.${key}.label`);
    return label.startsWith("options.") ? <Mono>{key}</Mono> : label;
  };
  const fact = (key, value, term) => ({
    key,
    label: term ? <Term k={term}>{t(`results.config.${key}`)}</Term> : t(`results.config.${key}`),
    value,
  });
  const { gpus = [], cpu } = hardware;

  return (
    <Section title={t("results.run.config")}>
      <div className="flex flex-col gap-6">
        <div>
          <h3 className="font-semibold">{t("results.config.optionsTitle")}</h3>
          <Facts
            className="mt-1"
            items={[
              fact("engine", engineName(summary.engine), "engine"),
              fact("quant", <QuantName quant={summary.quant} />, "quant"),
              !cloud && fact("context", context ? t("results.config.tokens", { n: formatNumber(Number(context), lang) }) : t("common.auto"), "context"),
              !cloud && fact("kv", kvText(kv, t), "kv"),
              engineOpts.nkvo != null && fact("nkvo", yesNo(engineOpts.nkvo)),
              engineOpts.ngl != null && fact("ngl", engineOpts.ngl >= 999 ? t("results.config.allLayers") : String(engineOpts.ngl)),
              opts.sampling?.temperature != null && fact("temperature", formatNumber(opts.sampling.temperature, lang, 2), "temperature"),
              opts.sampling?.top_p != null && fact("topP", formatNumber(opts.sampling.top_p, lang, 2)),
              opts.local_path && fact("file", <Mono className="break-all">{opts.local_path}</Mono>),
              { key: "id", label: t("results.run.id"), value: <Mono>{summary.id}</Mono> },
            ]}
          />
          {rest.length > 0 && (
            <Disclosure title={t("results.run.allOptions")} className="mt-2">
              <Facts items={rest.map(([k, v]) => ({ key: k, label: optionName(k), value: yesNo(v) }))} />
            </Disclosure>
          )}
        </div>
        <div>
          <h3 className="font-semibold">{t("results.config.hardwareTitle")}</h3>
          <Facts
            className="mt-1"
            items={[
              fact(
                "gpu",
                gpus.length ? gpus.map((g) => `${g.name} (${formatGb(g.vram_gb, lang)})`).join(", ") : NO_DATA,
              ),
              fact("ram", formatGb(hardware.ram_gb, lang)),
              fact("cpu", cpu ? `${cpu.name}, ${t("results.config.cores", { n: cpu.physical_cores })}` : NO_DATA),
              fact("os", hardware.os ? `${hardware.os} ${hardware.os_version ?? ""}` : NO_DATA),
            ]}
          />
        </div>
      </div>
    </Section>
  );
}
