import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderScreen } from '../helpers/render.js';

const api = vi.hoisted(() => ({ accessibility: vi.fn(), setAccessibility: vi.fn(), a11yAudit: vi.fn() }));
// AccessibilityAudit (rendered in the panel) reaches for deviceApi in its default
// props — the mock must expose it, otherwise the render crashes.
vi.mock('../../src/lib/api.js', () => ({ iosApi: api, deviceApi: { a11yAudit: vi.fn(), a11yAuditScale: vi.fn() } }));
import IosAccessibility from '../../src/components/device/IosAccessibility.js';

beforeEach(() => {
  vi.resetAllMocks();
  api.accessibility.mockResolvedValue({ voiceOver: false });
  api.setAccessibility.mockResolvedValue({ voiceOver: true });
});

function open(canControl = true) {
  return renderScreen(<StrictMode><IosAccessibility serial="IOS1" canControl={canControl} /></StrictMode>);
}

describe('Dostępność na iOS', () => {
  it('pokazuje VoiceOver i uczciwie wyjaśnia miejsce odtwarzania audio', async () => {
    const view = open();
    expect(await screen.findByRole('switch', { name: /VoiceOver/ })).not.toBeChecked();
    expect(screen.getByText(/hear the screen reader|słyszeć czytnik ekranu/i)).toBeInTheDocument();
    expect(api.setAccessibility).not.toHaveBeenCalled();
    view.unmount();
  });

  it('nie zmienia przełącznika optymistycznie i blokuje powtórne kliknięcie', async () => {
    let resolve!: (result: { voiceOver: boolean }) => void;
    api.setAccessibility.mockReturnValue(new Promise(r => { resolve = r; }));
    const view = open();
    const toggle = await screen.findByRole('switch', { name: /VoiceOver/ });
    fireEvent.click(toggle);
    expect(api.setAccessibility).toHaveBeenCalledWith('IOS1', true, expect.any(AbortSignal));
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
    fireEvent.click(toggle);
    expect(api.setAccessibility).toHaveBeenCalledTimes(1);
    await act(async () => { resolve({ voiceOver: true }); });
    expect(toggle).toBeChecked();
    expect(toggle).toBeEnabled();
    view.unmount();
  });

  it('błąd odczytu kończy ładowanie, nie udaje wyłączenia i pozwala ponowić', async () => {
    api.accessibility.mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
    const view = open();
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not read|Nie udało się odczytać/i);
    expect(screen.queryByRole('switch', { name: /VoiceOver/ })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    api.accessibility.mockResolvedValue({ voiceOver: true });
    fireEvent.click(screen.getByRole('button', { name: /Refresh|Odśwież/i }));
    expect(await screen.findByRole('switch', { name: /VoiceOver/ })).toBeChecked();
    expect(screen.queryByRole('alert')).toBeNull();
    view.unmount();
  });

  it('po utracie odpowiedzi na zmianę wymaga odczytu faktycznego stanu', async () => {
    api.setAccessibility.mockRejectedValue(new Error('connection lost'));
    const view = open();
    fireEvent.click(await screen.findByRole('switch', { name: /VoiceOver/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not confirm|Nie udało się potwierdzić/i);
    expect(screen.queryByRole('switch', { name: /VoiceOver/ })).toBeNull();
    api.accessibility.mockResolvedValue({ voiceOver: true });
    fireEvent.click(screen.getByRole('button', { name: /Refresh|Odśwież/i }));
    expect(await screen.findByRole('switch', { name: /VoiceOver/ })).toBeChecked();
    view.unmount();
  });

  it('bez aktywnej własnej sesji blokuje zmianę', async () => {
    const view = open(false);
    const toggle = await screen.findByRole('switch', { name: /VoiceOver/ });
    expect(toggle).toBeDisabled();
    fireEvent.click(toggle);
    expect(api.setAccessibility).not.toHaveBeenCalled();
    view.unmount();
  });

  it('zamykanie panelu przerywa oczekiwanie na odczyt', async () => {
    api.accessibility.mockReturnValue(new Promise(() => {}));
    const view = open();
    await waitFor(() => expect(api.accessibility).toHaveBeenCalled());
    const signal = api.accessibility.mock.calls.at(-1)![1] as AbortSignal;
    expect(signal.aborted).toBe(false);
    view.unmount();
    expect(signal.aborted).toBe(true);
  });
});
