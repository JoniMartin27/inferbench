import { Popover } from "radix-ui";
import { useT } from "../i18n/index.jsx";
import { TextLink } from "./Button.jsx";
import { cx } from "./cx.js";

// Palabra técnica que se explica al pulsarla. `k` es la entrada de strings/glossary.js.
//   <Term k="vram" />                      → enseña el nombre del glosario
//   <Term k="vram">memoria de la gráfica</Term>
export function Term({ k, children, className }) {
  const t = useT();
  const name = t(`glossary.${k}.name`);
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          title={t("common.whatIs", { term: name })}
          className={cx(
            "cursor-help rounded-sm text-left underline decoration-control decoration-dotted decoration-2 underline-offset-4 hover:decoration-accent",
            className,
          )}
        >
          {children ?? name}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          sideOffset={6}
          collisionPadding={12}
          aria-label={name}
          className="z-50 w-80 max-w-[90vw] animate-rise-in rounded-xl border border-line bg-surface p-4 text-sm font-normal normal-case text-fg shadow-xl"
        >
          <p className="font-semibold">{name}</p>
          <p className="mt-1">{t(`glossary.${k}.short`)}</p>
          <p className="mt-2 text-muted">{t(`glossary.${k}.more`)}</p>
          <TextLink to={`/help?term=${k}`} className="mt-3 inline-block">
            {t("common.learnMore")}
          </TextLink>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
