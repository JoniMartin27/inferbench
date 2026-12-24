// Datos del modelo tal como los publica su autor.
import { useI18n } from "../../i18n/index.jsx";
import { familyName } from "../../lib/catalog.js";
import { isImageModel } from "../../lib/domain.js";
import { NO_DATA, formatMonth, formatNumber, formatParams, tokensToWords } from "../../lib/format.js";
import { isNonCommercial } from "../../lib/modelGuide.js";
import { Facts, Section, Term, TextLink } from "../../ui/index.js";

const repoLink = (repo) =>
  repo ? <TextLink href={`https://huggingface.co/${repo}`}>{repo}</TextLink> : NO_DATA;

export function FactsSection({ model }) {
  const { t, lang } = useI18n();
  const image = isImageModel(model);
  const { image: defaults } = model;
  // La etiqueta «modelo:versión» de Ollama tiene su página en /library/modelo:versión.
  const ollama = model.ollama_tag && (
    <TextLink href={`https://ollama.com/library/${model.ollama_tag}`}>{model.ollama_tag}</TextLink>
  );
  return (
    <Section title={t("models.facts.title")}>
      <Facts
        className="gap-x-12"
        items={[
          { label: t("models.facts.family"), value: familyName(model.family) },
          { label: t("models.facts.released"), value: formatMonth(model.released, lang) },
          { label: <Term k="params" />, key: "params", value: formatParams(model.params_b, lang) },
          {
            label: t("models.facts.license"),
            value: (
              <>
                {model.license || NO_DATA}
                {isNonCommercial(model.license) && (
                  <span className="block text-sm font-normal text-muted">{t("models.facts.nonCommercial")}</span>
                )}
              </>
            ),
          },
          !image && {
            label: <Term k="context">{t("models.facts.context")}</Term>,
            key: "context",
            value: t("models.plan.contextValue", {
              tokens: formatNumber(model.max_ctx, lang),
              words: formatNumber(tokensToWords(model.max_ctx), lang),
            }),
          },
          !image && {
            label: <Term k="moe" />,
            key: "moe",
            value: model.is_moe
              ? t("models.facts.moeYes", { active: formatParams(model.active_b, lang) })
              : t("common.no"),
          },
          image && defaults && {
            label: t("models.facts.size"),
            value: t("models.facts.pixels", { w: defaults.default_size[0], h: defaults.default_size[1] }),
          },
          image && defaults && { label: <Term k="steps" />, key: "steps", value: defaults.default_steps },
          !image && { label: t("models.facts.repo"), value: repoLink(model.hf_repo) },
          { label: t(image ? "models.facts.files" : "models.facts.gguf"), value: repoLink(model.hf_gguf?.repo) },
          !image && { label: "Ollama", value: ollama || NO_DATA },
          { label: t("models.facts.tags"), value: model.tags.join(", ") },
        ]}
      />
    </Section>
  );
}
