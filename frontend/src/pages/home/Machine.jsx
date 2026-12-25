// Qué puede hacer este equipo: una frase, lo que supone y, plegado, el detalle técnico.
import { useI18n } from "../../i18n/index.jsx";
import { engineReady, isCloud } from "../../lib/domain.js";
import { NO_DATA, formatGb, formatNumber, formatParams } from "../../lib/format.js";
import { largestFluid } from "../../lib/home.js";
import { gpuCount, gpuMemory } from "../../lib/modelGuide.js";
import { useEngines, useHardware } from "../../state/queries.js";
import { Disclosure, Facts, QueryState, Section, Term, TextLink } from "../../ui/index.js";

function facts(hw, t, lang) {
  const cpu = hw.cpu ?? {};
  return [
    { label: t("home.machine.os"), value: `${hw.os} ${hw.os_version}` },
    { label: t("home.machine.cpu"), value: cpu.name || NO_DATA },
    { label: t("home.machine.cores"), value: `${cpu.physical_cores ?? NO_DATA} / ${cpu.logical_cores ?? NO_DATA}` },
    {
      label: t("home.machine.freq"),
      value: cpu.freq_mhz
        ? t("home.machine.ghz", { value: formatNumber(cpu.freq_mhz / 1000, lang, 1) })
        : NO_DATA,
    },
    { label: t("home.machine.ram"), value: formatGb(hw.ram_gb, lang) },
    { label: t("home.machine.ramFree"), value: formatGb(hw.ram_available_gb, lang) },
    ...hw.gpus.map((gpu, i) => ({
      key: `gpu-${i}`,
      label: t("home.machine.card", { n: i + 1 }),
      value: [
        gpu.name,
        formatGb(gpu.vram_gb, lang),
        gpu.driver && t("home.machine.driver", { driver: gpu.driver }),
      ]
        .filter(Boolean)
        .join(" · "),
    })),
  ];
}

export function Machine({ compat }) {
  const { t, lang } = useI18n();
  const hardware = useHardware();
  const { data: engines } = useEngines();
  const ready = engines?.filter((e) => !isCloud(e.meta.id) && engineReady(e)).length;

  return (
    <Section title={t("home.machine.title")}>
      <QueryState query={hardware}>
        {(hw) => {
          const gpu = hw.primary_vram_gb > 0 ? hw.gpus[0] : null;
          const count = gpuCount(hw);
          const vars = { gpu: gpu?.name, count, vram: formatGb(gpuMemory(hw), lang), ram: formatGb(hw.ram_gb, lang) };
          const sentence = !gpu ? "noGpu" : gpu.vendor === "apple" ? "unified" : count > 1 ? "gpus" : "gpu";
          const largest = largestFluid(compat.data);
          const size = largest && formatParams(largest, lang);
          return (
            <div className="flex flex-col gap-3">
              <p className="max-w-prose text-xl">{t(`home.machine.${sentence}`, vars)}</p>
              {compat.data && (
                <p className="max-w-prose text-muted">
                  {!gpu
                    ? t("home.machine.onCpu")
                    : size
                      ? t("home.machine.fluid", { size })
                      : t("home.machine.noFluid")}{" "}
                  {gpu && size && <Term k="params">{t("home.machine.sizeHelp", { size })}</Term>}
                </p>
              )}
              {ready != null && (
                <p className="text-muted">
                  {t("home.machine.enginesReady", { count: ready })}{" "}
                  <TextLink to="/engines">{t("home.machine.seeEngines")}</TextLink>
                </p>
              )}
              <Disclosure title={t("home.machine.details")}>
                <Facts items={facts(hw, t, lang)} className="sm:!grid-cols-1" />
              </Disclosure>
            </div>
          );
        }}
      </QueryState>
    </Section>
  );
}
