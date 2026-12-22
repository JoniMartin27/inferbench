import { useT } from "../../i18n/index.jsx";
import { MeasureFrame } from "./MeasureFrame.jsx";

export default function CompressionPage() {
  const t = useT();
  return <MeasureFrame lead={t("compression.lead")} />;
}
