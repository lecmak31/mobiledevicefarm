import { useI18n, LANGUAGES } from '../../lib/i18n/index.js';
import type { Language } from '../../lib/i18n/index.js';
import { useTheme, THEMES } from '../../lib/theme.js';
import type { Theme } from '../../lib/theme.js';

/**
 * Language and theme switchers in the nav bar.
 *
 * Two plain `select`s instead of a dropdown menu: there are only two and three
 * options, and the native control works with keyboard and screen reader without
 * any custom code.
 *
 * Collapsed to a code and a glyph: the full "Polski" and "Systemowy" took about
 * two hundred pixels in the bar, pushing the last tab off screen. These are set
 * once, while the tabs are for work and take priority; the full name stays in the
 * tooltip and the expanded list.
 */

const THEME_LABEL: Record<Theme, 'settings.themeLight' | 'settings.themeDark' | 'settings.themeAuto'> = {
  light: 'settings.themeLight',
  dark: 'settings.themeDark',
  auto: 'settings.themeAuto',
};

/** Glyph for the collapsed bar; the full name is in the expanded list. */
const THEME_ICON: Record<Theme, string> = {
  light: '☀',
  dark: '☾',
  auto: '◐',
};

export default function Preferences() {
  const { language, setLanguage, t } = useI18n();
  const { theme, setTheme } = useTheme();

  // Width set explicitly: a native select stretches to its longest option, so
  // without this "English" and "Systemowy" widened the bar even though collapsed
  // it shows two letters.
  const selectClass =
    'bg-transparent text-xs text-brand-content/80 border border-brand-content/25 ' +
    'rounded px-1 py-1 w-14 hover:text-brand-content focus:outline-none ' +
    'focus:ring-1 focus:ring-brand-content/40 cursor-pointer';

  return (
    <div className="flex items-center gap-2">
      <select
        value={language}
        onChange={(e) => setLanguage(e.target.value as Language)}
        aria-label={t('settings.language')}
        title={t('settings.language')}
        className={selectClass}
      >
        {(Object.keys(LANGUAGES) as Language[]).map((lang) => (
          <option key={lang} value={lang} className="text-content bg-surface">
            {lang.toUpperCase()}
          </option>
        ))}
      </select>

      <select
        value={theme}
        onChange={(e) => setTheme(e.target.value as Theme)}
        aria-label={t('settings.theme')}
        title={t('settings.theme')}
        className={selectClass}
      >
        {THEMES.map((option) => (
          <option key={option} value={option} className="text-content bg-surface">
            {option === theme ? THEME_ICON[option] : `${THEME_ICON[option]} ${t(THEME_LABEL[option])}`}
          </option>
        ))}
      </select>
    </div>
  );
}
