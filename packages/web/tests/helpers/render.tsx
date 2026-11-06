import { render } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { I18nProvider } from '../../src/lib/i18n/index.js';
import { ThemeProvider } from '../../src/lib/theme.js';

/**
 * Renders a screen together with the contexts it won't start without.
 *
 * Translations and theme are real — they have no network dependencies, and
 * stubbing them would only hide key errors. Auth and settings are substituted,
 * since a screen test isn't about how login works.
 */

export const ADMIN = {
  id: 'admin-1',
  email: 'admin@example.com',
  name: 'Administrator',
  role: 'admin',
  mustChangePassword: false,
};

export const TESTER = {
  id: 'tester-1',
  email: 'tester@example.com',
  name: 'Tester',
  role: 'tester',
  mustChangePassword: false,
};

export function renderScreen(ui: ReactElement, opts: { route?: string } = {}) {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[opts.route ?? '/']}>
      <ThemeProvider>
        <I18nProvider>{children}</I18nProvider>
      </ThemeProvider>
    </MemoryRouter>
  );

  return render(ui, { wrapper: Wrapper });
}

/** A short pause for requests in effects to finish. */
export const flush = () => new Promise((r) => setTimeout(r, 0));
