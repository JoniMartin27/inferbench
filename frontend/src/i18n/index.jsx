import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { DICTS } from "./dicts.js";
import { translate } from "./translate.js";

export const LANGUAGES = [
  { code: "es", label: "Español" },
  { code: "en", label: "English" },
];

const STORAGE_KEY = "inferbench:lang";

function initialLang() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && DICTS[saved]) return saved;
  } catch {
    /* sin localStorage: manda el idioma del sistema */
  }
  return (navigator.language || "en").toLowerCase().startsWith("es") ? "es" : "en";
}

const I18nContext = createContext(null);

export function I18nProvider({ children }) {
  const [lang, setLangState] = useState(initialLang);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((next) => {
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* el cambio vale para esta sesión */
    }
  }, []);

  const t = useCallback((key, vars) => translate(DICTS, lang, key, vars), [lang]);
  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

// const { t, lang, setLang } = useI18n();
export function useI18n() {
  return useContext(I18nContext);
}

// Atajo cuando solo hacen falta los textos.
export const useT = () => useI18n().t;
