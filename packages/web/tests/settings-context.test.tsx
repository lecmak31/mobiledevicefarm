import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';

/**
 * The shared settings source (lib/settings-context.tsx): loaded once, refreshed
 * from the server's answer after a save, and never blocking the UI.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock('../src/lib/api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/api.js')>()),
  settingsApi: { get: api.get, update: api.update },
}));

const { SettingsProvider, useSettings, useSettingsOptional, useHiddenNav } = await import('../src/lib/settings-context.js');

let ctx: ReturnType<typeof useSettings> | null = null;
function Probe() {
  ctx = useSettings();
  const hidden = useHiddenNav();
  return (
    <p data-testid="probe">
      {ctx.loading ? 'loading' : 'ready'}|{hidden.join(',')}|{String(ctx.settings['announcement.text'] ?? '')}
    </p>
  );
}

const probe = () => screen.getByTestId('probe').textContent;

beforeEach(() => {
  ctx = null;
  api.get.mockReset();
  api.update.mockReset();
});

describe('Kontekst ustawień farmy', () => {
  it('wczytuje ustawienia i definicje raz', async () => {
    api.get.mockResolvedValue({ settings: { 'nav.hidden': ['/bookings'] }, definitions: { 'recording.maxMinutes': { type: 'number', default: 3, min: 1, max: 30 } } });
    render(<SettingsProvider><Probe /></SettingsProvider>);
    expect(probe()).toMatch(/^loading/);
    await waitFor(() => expect(probe()).toBe('ready|/bookings|'));
    expect(ctx!.definitions['recording.maxMinutes']).toMatchObject({ max: 30 });
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('po zapisie bierze wartości z odpowiedzi serwera, nie z wysłanych', async () => {
    api.get.mockResolvedValue({ settings: { 'announcement.text': 'stary' }, definitions: {} });
    // The server trims/normalizes — the context must show what is really stored.
    api.update.mockResolvedValue({ settings: { 'announcement.text': 'z serwera' } });
    render(<SettingsProvider><Probe /></SettingsProvider>);
    await waitFor(() => expect(probe()).toBe('ready||stary'));

    await act(() => ctx!.save({ 'announcement.text': 'wysłany' }));
    expect(api.update).toHaveBeenCalledWith({ 'announcement.text': 'wysłany' });
    expect(probe()).toBe('ready||z serwera');
  });

  it('odmowa zapisu dociera do wołającego, a kontekst zostaje bez zmian', async () => {
    api.get.mockResolvedValue({ settings: { 'announcement.text': 'stary' }, definitions: {} });
    api.update.mockRejectedValue(new Error('Invalid settings'));
    render(<SettingsProvider><Probe /></SettingsProvider>);
    await waitFor(() => expect(probe()).toBe('ready||stary'));

    await expect(ctx!.save({ 'announcement.text': 'x' })).rejects.toThrow('Invalid settings');
    expect(probe()).toBe('ready||stary');
  });

  it('błąd wczytania nie blokuje interfejsu — wszystkie zakładki widoczne', async () => {
    api.get.mockRejectedValue(new Error('offline'));
    render(<SettingsProvider><Probe /></SettingsProvider>);
    await waitFor(() => expect(probe()).toBe('ready||'));
  });

  it('nav.hidden w złym kształcie znaczy „nic nie ukryte”', async () => {
    api.get.mockResolvedValue({ settings: { 'nav.hidden': '/bookings' }, definitions: {} });
    render(<SettingsProvider><Probe /></SettingsProvider>);
    await waitFor(() => expect(probe()).toBe('ready||'));
  });

  it('bez dostawcy: useSettings rzuca, useSettingsOptional zwraca null', () => {
    function Optional() {
      return <p data-testid="opt">{String(useSettingsOptional())}</p>;
    }
    render(<Optional />);
    expect(screen.getByTestId('opt').textContent).toBe('null');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Probe />)).toThrow(/SettingsProvider/);
    spy.mockRestore();
  });
});
