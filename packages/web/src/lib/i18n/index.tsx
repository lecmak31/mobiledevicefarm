import { createContext, useContext, useState, useCallback } from 'react';
import type { ReactNode } from 'react';
import { en } from './en.js';
import { pl } from './pl.js';
import type { TranslationKey } from './en.js';
import { SERVER_ERRORS } from './server-errors.js';

/**
 * UI translations.
 *
 * Hand-rolled, no library: two languages and a flat key map don't justify a
 * dependency the size of react-i18next. In return we get full typing — a typo in a
 * key or a missing translation is a compile error.
 */

export const LANGUAGES = {
  pl: { label: 'Polski', dict: pl },
  en: { label: 'English', dict: en as Record<TranslationKey, string> },
} as const;

export type Language = keyof typeof LANGUAGES;

const STORAGE_KEY = 'mdf.language';

/**
 * Text substitution: `{name}` replaced by its value.
 * Deliberately simple — no pluralization or formatting, since no text in this UI
 * needs it. When it does, reach for a library rather than growing this.
 */
export type Vars = Record<string, string | number>;

function interpolate(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, key) =>
    key in vars ? String(vars[key]) : match
  );
}

function detectLanguage(): Language {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && stored in LANGUAGES) return stored as Language;
  } catch {
    // Private window or blocked site data — carry on with detection.
  }

  // English is the default: a technical tool, and teams are often mixed.
  // We only use Polish for an explicitly Polish browser — there it's more
  // accurate than English and costs nothing.
  return navigator.language?.toLowerCase().startsWith('pl') ? 'pl' : 'en';
}

/*
  Language for code outside React (the API client translating server errors).
  The provider keeps it in sync; before it mounts it is detected the same way.
*/
let currentLanguage: Language | null = null;

export function getCurrentLanguage(): Language {
  return (currentLanguage ??= detectLanguage());
}

export function setCurrentLanguage(lang: Language): void {
  currentLanguage = lang;
}

/**
 * Sentence for a server error `code` in the current language, `params` filled
 * in; `fallback` (the server's own `error`) when the code is unknown.
 */
export function translateServerError(
  code: string | undefined,
  params: Vars | undefined,
  fallback: string
): string {
  const entry = code && Object.hasOwn(SERVER_ERRORS, code) ? SERVER_ERRORS[code] : undefined;
  return entry ? interpolate(entry[getCurrentLanguage()], params) : fallback;
}

interface I18nContextValue {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (key: TranslationKey, vars?: Vars) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => {
    const detected = detectLanguage();
    setCurrentLanguage(detected);
    return detected;
  });

  const setLanguage = useCallback((lang: Language) => {
    setCurrentLanguage(lang);
    setLanguageState(lang);
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      // The choice won't survive a refresh, but it works for this session.
    }
    document.documentElement.lang = lang;
  }, []);

  const t = useCallback(
    (key: TranslationKey, vars?: Vars) =>
      interpolate(LANGUAGES[language].dict[key], vars),
    [language]
  );

  return (
    <I18nContext.Provider value={{ language, setLanguage, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within I18nProvider');
  return ctx;
}

/** Shortcut for components that only need the translator. */
export function useT() {
  return useI18n().t;
}

export type { TranslationKey };
