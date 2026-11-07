import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { renderScreen } from '../helpers/render.js';

/**
 * iOS control screen × farm settings: the "Open URL" field starts from
 * apps.openUrlDefault. Rendered under the REAL SettingsProvider, so the timing of
 * GET /settings against the screen's mount is part of the test.
 */

const api = vi.hoisted(() => ({
  get: vi.fn(), acquire: vi.fn(), release: vi.fn(), orientation: vi.fn(), info: vi.fn(),
  accessibility: vi.fn(), openUrl: vi.fn(), settings: vi.fn(),
}));
vi.mock('../../src/lib/api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/api.js')>()),
  deviceApi: { get: api.get },
  iosApi: {
    acquire: api.acquire, release: api.release, orientation: api.orientation, info: api.info,
    accessibility: api.accessibility, openUrl: api.openUrl,
  },
  settingsApi: { get: api.settings, update: vi.fn() },
}));

const { SettingsProvider, useSettings } = await import('../../src/lib/settings-context.js');
const { default: IosControl } = await import('../../src/pages/IosControl.js');

/** Mounts the screen only once settings are in — like opening a phone from the list. */
function AfterSettings() {
  return useSettings().loading ? null : <IosControl />;
}

/** `direct`: the screen mounts together with the provider — a page refresh on /ios/:serial. */
function open({ direct = false } = {}) {
  return renderScreen(
    <SettingsProvider>
      <Routes>
        <Route path="/ios/:serial" element={direct ? <IosControl /> : <AfterSettings />} />
      </Routes>
    </SettingsProvider>,
    { route: '/ios/IOS1' }
  );
}

const urlField = () => screen.findByPlaceholderText('https://…');

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ device: { serial: 'IOS1', platform: 'ios', status: 'online', model: 'iPhone' }, activeSession: { id: 'session-1' } });
  api.acquire.mockResolvedValue({ ok: true, sessionId: 'session-1' });
  api.release.mockResolvedValue({ ok: true });
  api.info.mockResolvedValue({ deviceName: 'Test iPhone', missingSections: [] });
  api.accessibility.mockResolvedValue({ voiceOver: false });
  api.openUrl.mockResolvedValue({ ok: true });
});
afterEach(async () => {
  await new Promise((r) => setTimeout(r, 250));
});

describe('Sterowanie iOS: domyślny adres „Otwórz URL”', () => {
  it('pole startuje z adresem z ustawień, gdy ustawienia są już wczytane', async () => {
    api.settings.mockResolvedValue({ settings: { 'apps.openUrlDefault': 'https://portal.example.com/ios' }, definitions: {} });
    open();
    expect(await urlField()).toHaveValue('https://portal.example.com/ios');
  });

  it('bez ustawienia pole jest puste i nie da się otworzyć pustego adresu', async () => {
    api.settings.mockResolvedValue({ settings: { 'apps.openUrlDefault': '' }, definitions: {} });
    open();
    const field = await urlField();
    expect(field).toHaveValue('');
    await userEvent.click(screen.getByRole('button', { name: /^(open|otwórz)$/i }));
    expect(api.openUrl).not.toHaveBeenCalled();
  });

  it('wysyła wpisany adres na telefon', async () => {
    api.settings.mockResolvedValue({ settings: {}, definitions: {} });
    open();
    const field = await urlField();
    await userEvent.type(field, 'https://example.org/');
    await userEvent.click(screen.getByRole('button', { name: /^(open|otwórz)$/i }));
    await waitFor(() => expect(api.openUrl).toHaveBeenCalledWith('IOS1', 'https://example.org/'));
  });

  /**
   * Known bug: the field reads apps.openUrlDefault once, in useState's initial
   * value. On a direct page load (refresh, link, new tab) the screen mounts while
   * GET /settings is still in flight, so the default never arrives. Flip this to
   * a plain `it` once the field follows the setting.
   */
  it.fails('BŁĄD: ustawienia wczytane po wejściu na ekran też wypełniają pole', async () => {
    let answer!: (v: unknown) => void;
    api.settings.mockReturnValue(new Promise((r) => (answer = r)));
    open({ direct: true });
    const field = await urlField();
    answer({ settings: { 'apps.openUrlDefault': 'https://portal.example.com/ios' }, definitions: {} });
    await waitFor(() => expect(field).toHaveValue('https://portal.example.com/ios'), { timeout: 1000 });
  });
});
