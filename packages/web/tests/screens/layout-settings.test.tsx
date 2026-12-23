import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen, ADMIN, TESTER } from '../helpers/render.js';

/**
 * The header × farm settings: nav.hidden removes tabs from the bar and the
 * announcement (announcement.*, via /public/info) sits under the header. Real
 * SettingsProvider, so a save on the settings screen must reach the bar at once.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn(), info: vi.fn() }));
vi.mock('../../src/lib/api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/api.js')>()),
  settingsApi: { get: api.get, update: api.update },
  publicApi: { info: api.info },
}));

let currentUser: Record<string, unknown> = ADMIN;
vi.mock('../../src/lib/auth-context.js', () => ({
  useAuth: () => ({ user: currentUser, logout: vi.fn() }),
}));

const { SettingsProvider } = await import('../../src/lib/settings-context.js');
const { default: Layout } = await import('../../src/components/layout/Layout.js');
const { default: FarmSettings } = await import('../../src/pages/FarmSettings.js');

const INFO = (announcement: { text: string; level: 'info' | 'warning' | 'critical' } | null) => ({
  version: '0.5.1', commit: 'abc1234', builtAt: null, announcement,
  signupOpen: true, identifierLabel: '', emailResetEnabled: false,
});

function renderShell(child = <p>page</p>) {
  return renderScreen(
    <SettingsProvider>
      <Layout>{child}</Layout>
    </SettingsProvider>
  );
}

const nav = () => screen.getByRole('navigation', { name: /main navigation|nawigacja/i });
const tabLabels = () => within(nav()).getAllByRole('link').map((a) => a.textContent?.trim());

beforeEach(() => {
  currentUser = ADMIN;
  sessionStorage.clear();
  api.get.mockReset().mockResolvedValue({ settings: { 'nav.hidden': [] }, definitions: {} });
  api.update.mockReset().mockImplementation(async (changes: Record<string, unknown>) => ({ settings: changes }));
  api.info.mockReset().mockResolvedValue(INFO(null));
});

describe('Nav bar and nav.hidden', () => {
  it('hidden tabs disappear from the bar - for an admin too', async () => {
    api.get.mockResolvedValue({ settings: { 'nav.hidden': ['/bookings', '/admin/teams'] }, definitions: {} });
    renderShell();
    await waitFor(() => expect(tabLabels()).not.toContain('Bookings'));
    expect(tabLabels()).not.toContain('Teams');
    expect(tabLabels()).toContain('Dashboard');
    expect(tabLabels()).toContain('Settings');
  });

  it('an empty list or no settings keeps all tabs', async () => {
    api.get.mockRejectedValue(new Error('offline'));
    renderShell();
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(tabLabels()).toContain('Bookings');
    expect(tabLabels()).toContain('Artifacts');
  });

  it('a person without admin rights does not see a hidden tab either', async () => {
    currentUser = TESTER;
    api.get.mockResolvedValue({ settings: { 'nav.hidden': ['/artifacts'] }, definitions: {} });
    renderShell();
    await waitFor(() => expect(tabLabels()).not.toContain('Artifacts'));
    expect(tabLabels()).toContain('Bookings');
    expect(tabLabels()).not.toContain('Users'); // admin-only, independent of nav.hidden
  });

  it('saving on the settings screen hides the tab in the bar right away', async () => {
    // The settings context exists so the bar follows a save without a reload.
    renderShell(<FarmSettings />);
    await waitFor(() => expect(tabLabels()).toContain('Bookings'));

    await userEvent.click(screen.getByRole('button', { name: /^(interface|interfejs)/i }));
    const group = screen.getByRole('group', { name: /navigation tabs|zakładki/i });
    await userEvent.click(within(group).getByRole('checkbox', { name: /^(bookings|rezerwacje)$/i }));
    // Not before saving — the form works on its own copy.
    expect(tabLabels()).toContain('Bookings');

    await userEvent.click(screen.getByRole('button', { name: /^(save|zapisz)$/i }));
    await waitFor(() => expect(tabLabels()).not.toContain('Bookings'));
    expect(api.update.mock.calls[0][0]['nav.hidden']).toEqual(['/bookings']);
  });
});

describe('Announcement below the header', () => {
  it('shows the announcement below the header, not inside it', async () => {
    api.info.mockResolvedValue(INFO({ text: 'Przerwa w sobotę', level: 'warning' }));
    renderShell();
    const bar = (await screen.findByText('Przerwa w sobotę')).closest('[role="status"]')!;
    expect(screen.getByRole('banner')).not.toContainElement(bar as HTMLElement);
    expect(bar.className).toMatch(/bg-warn-surface/);
    // Full-width bar variant, not the login card.
    expect(bar.className).toMatch(/border-x-0/);
    expect(bar.className).not.toMatch(/rounded-lg/);
  });

  it('without an announcement (disabled or empty) there is no bar', async () => {
    renderShell();
    await waitFor(() => expect(api.info).toHaveBeenCalled());
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
