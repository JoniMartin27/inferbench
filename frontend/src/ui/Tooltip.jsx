import { Tooltip as Radix } from "radix-ui";

// Solo para nombrar un botón de icono. Una explicación que haga falta para decidir va en el
// texto o en un <Term>: un tooltip no se ve en táctil.
export function Tooltip({ text, children }) {
  return (
    <Radix.Root delayDuration={300}>
      <Radix.Trigger asChild>{children}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          sideOffset={6}
          className="z-50 max-w-xs animate-fade-in rounded-md bg-fg px-2.5 py-1.5 text-sm text-bg shadow-lg"
        >
          {text}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

export const TooltipProvider = Radix.Provider;
