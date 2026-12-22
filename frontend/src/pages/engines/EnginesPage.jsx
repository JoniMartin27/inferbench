import { useState } from "react";
import { useI18n } from "../../i18n/index.jsx";
import { ENGINES, ENGINE_GROUPS } from "../../lib/domain.js";
import { useApiKeys, useEngines } from "../../state/queries.js";
import { useModules } from "../../state/modules.jsx";
import { Card, Page, QueryState, Section } from "../../ui/index.js";
import { DockerNotice } from "./DockerNotice.jsx";
import { EngineRow } from "./EngineRow.jsx";
import { LogsDialog } from "./LogsDialog.jsx";
import { StartDialog } from "./StartDialog.jsx";

export default function EnginesPage() {
  const { t } = useI18n();
  const engines = useEngines({ poll: true });
  const { data: savedKeys } = useApiKeys();
  const { isEnabled } = useModules();
  const [starting, setStarting] = useState(null); // { id, runtime? }
  const [logs, setLogs] = useState(null); // id
  const byId = (id) => engines.data?.find((e) => e.meta.id === id);
  const keysOn = isEnabled("cloud_keys");

  return (
    <Page title={t("engines.title")} lead={t("engines.lead")}>
      <QueryState query={engines}>
        {(list) =>
          ENGINE_GROUPS.map((group) => {
            const rows = list.filter((e) => ENGINES[e.meta.id]?.group === group);
            if (!rows.length) return null;
            return (
              <Section
                key={group}
                title={t(`domain.engine.group.${group}`)}
                description={t(`domain.engine.groupDesc.${group}`)}
              >
                {group === "docker" && <DockerNotice engines={rows} />}
                <Card as="ul" padded={false} className="divide-y divide-line">
                  {rows.map((engine) => (
                    <EngineRow
                      key={engine.meta.id}
                      engine={engine}
                      keysOn={keysOn}
                      keySaved={savedKeys?.[ENGINES[engine.meta.id].key]}
                      onStart={(runtime) => setStarting({ id: engine.meta.id, runtime })}
                      onLogs={() => setLogs(engine.meta.id)}
                    />
                  ))}
                </Card>
              </Section>
            );
          })
        }
      </QueryState>
      {starting && byId(starting.id) && (
        <StartDialog
          engine={byId(starting.id)}
          runtime={starting.runtime}
          onClose={() => setStarting(null)}
        />
      )}
      {logs && byId(logs) && <LogsDialog engine={byId(logs)} onClose={() => setLogs(null)} />}
    </Page>
  );
}
