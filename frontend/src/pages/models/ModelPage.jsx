// Ficha de un modelo: ¿me sirve en este equipo, con qué configuración y qué puedo hacer con él?
import { useLocation, useParams } from "react-router";
import { SearchX } from "lucide-react";
import { ModelUses } from "../../components/domain.jsx";
import { useI18n } from "../../i18n/index.jsx";
import { familyName } from "../../lib/catalog.js";
import { isImageModel, modelUses } from "../../lib/domain.js";
import { formatParams } from "../../lib/format.js";
import { repoOfHubId } from "../../lib/hub.js";
import { useAnyModel } from "../../state/hub.js";
import { Button, EmptyState, ErrorState, Loading, Meta, Page, Section, TextLink } from "../../ui/index.js";
import { FactsSection } from "./FactsSection.jsx";
import { TextModel } from "./TextModel.jsx";

// Los modelos de imagen no se calculan ni se miden: solo se usan.
function ImageModel({ model, frame }) {
  const { t } = useI18n();
  return (
    <Page
      {...frame}
      actions={
        <Button variant="primary" to={`/use?model=${encodeURIComponent(model.id)}`}>
          {t("common.useModel")}
        </Button>
      }
    >
      <Section title={t("models.image.title")}>
        <div className="flex max-w-prose flex-col gap-3">
          <p>{t("models.image.body")}</p>
          <p className="text-muted">{t(model.image?.offload_to_cpu ? "models.image.offload" : "models.image.gpu")}</p>
          <p className="text-muted">{t("models.image.noMeasure")}</p>
        </div>
      </Section>
      <FactsSection model={model} />
    </Page>
  );
}

export default function ModelPage() {
  const { t, lang } = useI18n();
  const { id } = useParams();
  const { state } = useLocation();
  const { data: model, isPending, error, refetch, reading } = useAnyModel(id);
  const back = { to: state?.from ?? "/models", label: t(state?.from ? "models.page.backToList" : "models.title") };

  if (!model) {
    return (
      <Page title={reading ? repoOfHubId(id) : isPending || error ? id : t("models.page.unknown")} back={back}>
        {isPending && <Loading label={reading ? t("hub.opening", { name: repoOfHubId(id) }) : undefined} />}
        {error && (
          <ErrorState error={error} title={reading ? t("hub.openError") : undefined} onRetry={refetch} />
        )}
        {error && reading && <TextLink href={`https://huggingface.co/${repoOfHubId(id)}`}>{t("hub.seeRepo")}</TextLink>}
        {!isPending && !error && (
          <EmptyState
            icon={SearchX}
            title={t("models.page.unknownTitle", { id })}
            action={
              <Button variant="primary" to="/models">
                {t("models.page.explore")}
              </Button>
            }
          >
            {t("models.page.unknownBody")}
          </EmptyState>
        )}
      </Page>
    );
  }

  const frame = {
    title: model.name,
    back,
    lead: (
      <Meta>
        {modelUses(model).length > 0 && <ModelUses model={model} />}
        {formatParams(model.params_b, lang)}
        {t("models.page.family", { family: familyName(model.family) })}
      </Meta>
    ),
  };
  return isImageModel(model) ? (
    <ImageModel model={model} frame={frame} />
  ) : (
    <TextModel key={model.id} model={model} frame={frame} />
  );
}
