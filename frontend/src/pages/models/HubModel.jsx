// Lo que tiene de distinto la ficha de un modelo abierto desde Hugging Face.
import { useNavigate } from "react-router";
import { useI18n } from "../../i18n/index.jsx";
import { removeHubModel } from "../../state/hub.js";
import { Button, Callout, TextLink, useConfirm, useToast } from "../../ui/index.js";

export function HubNotice({ model }) {
  const { t } = useI18n();
  const { repo } = model.hf_gguf;
  return (
    <Callout>
      {t("hub.notice", { author: repo.split("/")[0] })}{" "}
      <TextLink href={`https://huggingface.co/${repo}`}>{t("hub.seeRepo")}</TextLink>
    </Callout>
  );
}

export function RemoveFromList({ model }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const remove = async () => {
    const sure = await confirm({
      title: t("hub.removeTitle", { name: model.name }),
      body: t("hub.removeBody"),
      action: t("hub.remove"),
    });
    if (!sure) return;
    navigate("/models"); // antes de quitarlo: su ficha lo volvería a leer
    try {
      await removeHubModel(model);
      toast.ok(t("hub.removed", { name: model.name }));
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <Button className="self-start" variant="ghost" onClick={remove}>
      {t("hub.remove")}
    </Button>
  );
}
