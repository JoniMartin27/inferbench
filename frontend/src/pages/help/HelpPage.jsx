import { useI18n } from "../../i18n/index.jsx";
import { Card, Disclosure, Page, Section, TextLink } from "../../ui/index.js";
import { Glossary } from "./Glossary.jsx";

const STEPS = [
  ["home", "/"],
  ["models", "/models"],
  ["measure", "/measure"],
  ["use", "/use"],
  ["results", "/results"],
];
// Con `to`, la respuesta lleva además a la pantalla de la que habla.
const FAQ = [
  ["privacy"],
  ["slow"],
  ["space", "/settings/folders"],
  ["version"],
  ["docker", "/engines"],
  ["code", "/settings/about"],
  ["score"],
];

export default function HelpPage() {
  const { t } = useI18n();
  return (
    <Page title={t("help.title")} lead={t("help.lead")}>
      <Section title={t("help.steps.title")}>
        <Card as="ol" padded={false} className="divide-y divide-line">
          {STEPS.map(([id, to], i) => (
            <li key={id} className="flex gap-4 px-5 py-4">
              <span
                aria-hidden
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-control text-sm font-semibold"
              >
                {i + 1}
              </span>
              <div className="min-w-0">
                <h3 className="font-semibold">{t(`help.steps.${id}.title`)}</h3>
                <p className="max-w-prose text-muted">{t(`help.steps.${id}.body`)}</p>
                <TextLink to={to} className="mt-1 inline-block text-sm">
                  {t(`help.steps.${id}.link`)}
                </TextLink>
              </div>
            </li>
          ))}
        </Card>
      </Section>
      <Section title={t("help.faq.title")}>
        <div className="flex flex-col gap-1">
          {FAQ.map(([id, to]) => (
            <Disclosure key={id} title={t(`help.faq.${id}.q`)}>
              <p className="max-w-prose">{t(`help.faq.${id}.a`)}</p>
              {to && (
                <TextLink to={to} className="mt-2 inline-block">
                  {t(`help.faq.${id}.link`)}
                </TextLink>
              )}
            </Disclosure>
          ))}
        </div>
      </Section>
      <Glossary />
    </Page>
  );
}
