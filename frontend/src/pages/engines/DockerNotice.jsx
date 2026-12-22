// Una vez para todo el grupo, no en cada motor.
import { useI18n } from "../../i18n/index.jsx";
import { dockerReady } from "../../lib/engineStatus.js";
import { Button, Callout } from "../../ui/index.js";

const DOCKER_URL = "https://docs.docker.com/get-docker/";
const KNOWN = ["sdkMissing", "startDockerDesktop", "installDockerDesktop"];

export function DockerNotice({ engines }) {
  const { t } = useI18n();
  if (engines.some(dockerReady)) return null;
  const docker = engines[0]?.runtimes.find((r) => r.runtime === "docker");
  if (!docker) return null;
  const key = KNOWN.includes(docker.detail_key) ? docker.detail_key : "other";
  return (
    <Callout
      tone="warn"
      actions={
        key !== "startDockerDesktop" && (
          <Button size="sm" href={DOCKER_URL}>
            {t("engines.docker.get")}
          </Button>
        )
      }
    >
      <p>
        {t(`engines.docker.${key}`)} {t("engines.docker.rest")}
      </p>
      {key === "other" && docker.detail && (
        <p className="mt-1 break-words text-sm text-muted">
          {t("common.technicalDetail")}: {docker.detail}
        </p>
      )}
    </Callout>
  );
}
