import { useParams } from "react-router";
import { useT } from "../../i18n/index.jsx";
import { useModelName } from "../../components/domain.jsx";
import { Page } from "../../ui/index.js";

export default function ModelPage() {
  const t = useT();
  const { id } = useParams();
  const modelName = useModelName();
  return <Page title={modelName(id)} back={{ to: "/models", label: t("models.title") }} />;
}
