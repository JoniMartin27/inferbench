import { API_BASE } from "../../api/client.js";
import { useI18n } from "../../i18n/index.jsx";
import { NO_DATA } from "../../lib/format.js";
import { useConnection, useDocker } from "../../state/connection.jsx";
import { DataTable, Disclosure, Facts, Mono, Section, TextLink } from "../../ui/index.js";
import { version } from "../../../package.json";

const REPO = "https://github.com/JoniMartin27/inferbench";

// Verificadas en backend/ (core/hardware.py, core/benchmark.py, core/bench/code_exec.py,
// core/native_runtime.py, core/lookspan.py).
const VARS = [
  ["INFERBENCH_GPU_RESERVE_GB", "gpuReserve"],
  ["INFERBENCH_NATIVE_VRAM_MARGIN_GB", "nativeMargin"],
  ["INFERBENCH_DOCKER_VRAM_OVERHEAD_GB", "dockerOverhead"],
  ["INFERBENCH_BENCH_ITERS", "iterations"],
  ["INFERBENCH_BENCH_NO_WARMUP", "noWarmup"],
  ["INFERBENCH_CODE_EXEC", "codeExec"],
  ["INFERBENCH_ENGINE_HOST", "engineHost"],
  ["LOOKSPAN_ENDPOINT", "lookspan"],
];

export function About() {
  const { t } = useI18n();
  const backend = useConnection().info?.version;
  const docker = useDocker();
  return (
    <>
      <Section title={t("settings.about.app")}>
        <Facts
          className="max-w-xl sm:!grid-cols-1"
          items={[
            { label: t("settings.about.appVersion"), value: version },
            { label: t("settings.about.backendVersion"), value: backend ?? NO_DATA },
            { label: t("settings.about.address"), value: <Mono>{API_BASE || window.location.origin}</Mono> },
            {
              label: t("settings.about.docker"),
              value: !docker
                ? NO_DATA
                : docker.available
                  ? t("settings.about.dockerOn", { version: docker.version ?? NO_DATA })
                  : t("settings.about.dockerOff"),
            },
          ]}
        />
        <p>
          <TextLink href={REPO}>{t("settings.about.repo")}</TextLink>
        </p>
        <p className="text-muted">{t("settings.about.fervon")}</p>
      </Section>
      <Disclosure title={t("settings.about.env")}>
        <p className="mb-4 max-w-prose text-muted">{t("settings.about.envHelp")}</p>
        <DataTable
          caption={t("settings.about.envCaption")}
          rows={VARS}
          rowKey={([name]) => name}
          columns={[
            { key: "name", header: t("settings.about.name"), rowHeader: true, render: ([name]) => <Mono>{name}</Mono> },
            {
              key: "purpose",
              header: t("settings.about.purpose"),
              className: "min-w-64",
              render: ([, key]) => t(`settings.about.vars.${key}.purpose`),
            },
            {
              key: "fallback",
              header: t("settings.about.fallback"),
              className: "min-w-40",
              render: ([, key]) => t(`settings.about.vars.${key}.fallback`),
            },
          ]}
        />
      </Disclosure>
    </>
  );
}
