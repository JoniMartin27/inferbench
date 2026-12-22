import { NavLink } from "react-router";
import { Boxes, ClipboardList, CircleHelp, Cpu, Gauge, House, MessageSquare, Settings } from "lucide-react";
import { useT } from "../i18n/index.jsx";
import { cx } from "../ui/index.js";

// La navegación va por lo que se quiere hacer. Lo de configurar y consultar, aparte.
const MAIN = [
  { to: "/", key: "home", icon: House },
  { to: "/models", key: "models", icon: Boxes },
  { to: "/measure", key: "measure", icon: Gauge },
  { to: "/results", key: "results", icon: ClipboardList },
  { to: "/use", key: "use", icon: MessageSquare },
];
const SECONDARY = [
  { to: "/engines", key: "engines", icon: Cpu },
  { to: "/settings", key: "settings", icon: Settings },
  { to: "/help", key: "help", icon: CircleHelp },
];

function NavList({ items, label, onNavigate }) {
  const t = useT();
  return (
    <nav aria-label={label}>
      <ul className="flex flex-col gap-1">
        {items.map(({ to, key, icon: Icon }) => (
          <li key={key}>
            <NavLink
              to={to}
              end={to === "/"}
              onClick={onNavigate}
              className={({ isActive }) =>
                cx(
                  "flex min-h-10 items-center gap-3 rounded-lg px-3 font-semibold transition-colors",
                  isActive ? "bg-accent-soft text-accent-text" : "text-muted hover:bg-surface-2 hover:text-fg",
                )
              }
            >
              <Icon size={18} aria-hidden />
              {t(`shell.nav.${key}`)}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function Brand() {
  return (
    <span className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
      <img src="./favicon.svg" alt="" className="h-7 w-7" />
      InferBench
    </span>
  );
}

export function Navigation({ onNavigate }) {
  const t = useT();
  return (
    <div className="flex flex-1 flex-col justify-between gap-8">
      <NavList items={MAIN} label={t("shell.mainNav")} onNavigate={onNavigate} />
      <div>
        <NavList items={SECONDARY} label={t("shell.secondaryNav")} onNavigate={onNavigate} />
        <p className="mt-5 px-3 text-xs text-muted">{t("shell.partOf")}</p>
      </div>
    </div>
  );
}
