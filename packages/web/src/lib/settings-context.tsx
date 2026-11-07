import { PUBLIC_INFO_STALE } from './public-info.js';
import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import type { ReactNode } from 'react';
import { settingsApi, type SettingDefinition, type SettingValue } from './api.js';

/**
 * Global farm settings, loaded once.
 *
 * The nav bar and the settings page read the same values, so fetching them
 * separately would mean tabs only disappear after a page reload once saved. Saving
 * goes through this context and refreshes the single shared source immediately.
 */

interface SettingsContextValue {
  settings: Record<string, SettingValue>;
  definitions: Record<string, SettingDefinition>;
  loading: boolean;
  save: (changes: Record<string, SettingValue>) => Promise<void>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Record<string, SettingValue>>({});
  const [definitions, setDefinitions] = useState<Record<string, SettingDefinition>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    settingsApi
      .get()
      .then((d) => {
        setSettings(d.settings);
        setDefinitions(d.definitions);
      })
      // Settings must not block the UI: without them the defaults apply,
      // i.e. everything visible.
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, []);

  const save = useCallback(async (changes: Record<string, SettingValue>) => {
    const { settings: saved } = await settingsApi.update(changes);
    setSettings(saved);
    window.dispatchEvent(new Event(PUBLIC_INFO_STALE));
  }, []);

  return (
    <SettingsContext.Provider value={{ settings, definitions, loading, save }}>
      {children}
    </SettingsContext.Provider>
  );
}

export type { SettingValue };

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used within SettingsProvider');
  return ctx;
}

/**
 * Non-throwing variant for when there's no provider — for reading feature flags
 * where a missing context should mean "off by default" (e.g. screen tests rendered
 * without `SettingsProvider`), instead of crashing the render.
 */
export function useSettingsOptional(): SettingsContextValue | null {
  return useContext(SettingsContext);
}

/** Hidden tabs; no value means "everything visible". */
export function useHiddenNav(): string[] {
  const { settings } = useSettings();
  const value = settings['nav.hidden'];
  return Array.isArray(value) ? value : [];
}
