import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

const THEME_KEY = "inferbench:theme";
export const THEMES = ["system", "light", "dark"];

const read = (storage, key) => {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
};
const write = (storage, key, value) => {
  try {
    storage.setItem(key, value);
  } catch {
    /* vale para esta sesión */
  }
};

const ThemeContext = createContext(null);

export function ThemeProvider({ children }) {
  const [theme, setThemeState] = useState(() => {
    const saved = read(localStorage, THEME_KEY);
    return THEMES.includes(saved) ? saved : "system";
  });

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      document.documentElement.dataset.theme =
        theme === "system" ? (media.matches ? "light" : "dark") : theme;
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  const setTheme = useCallback((next) => {
    setThemeState(next);
    write(localStorage, THEME_KEY, next);
  }, []);

  const value = useMemo(() => ({ theme, setTheme }), [theme, setTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);

// Como useState, pero lo que se está rellenando no se pierde al cambiar de página ni al
// recargar. Dura lo que dure la sesión. No guardar claves ni secretos aquí.
export function useDraft(name, initial) {
  const key = `inferbench:draft:${name}`;
  const [value, setValue] = useState(() => {
    const raw = read(sessionStorage, key);
    if (raw == null) return initial;
    try {
      const saved = JSON.parse(raw);
      // Los campos añadidos después de guardar toman su valor inicial.
      return initial && typeof initial === "object" && !Array.isArray(initial)
        ? { ...initial, ...saved }
        : saved;
    } catch {
      return initial;
    }
  });
  useEffect(() => write(sessionStorage, key, JSON.stringify(value)), [key, value]);
  return [value, setValue];
}
