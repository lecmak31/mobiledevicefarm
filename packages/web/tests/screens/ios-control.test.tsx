import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { renderScreen } from '../helpers/render.js';

const api = vi.hoisted(() => ({ get: vi.fn(), acquire: vi.fn(), release: vi.fn(), orientation: vi.fn(), info: vi.fn(), accessibility: vi.fn(), setAccessibility: vi.fn() }));
vi.mock('../../src/lib/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/lib/api.js')>(),
  deviceApi: { get: api.get },
  iosApi: { acquire: api.acquire, release: api.release, orientation: api.orientation, info: api.info, accessibility: api.accessibility, setAccessibility: api.setAccessibility },
}));
import { ApiError } from '../../src/lib/api.js';
import IosControl from '../../src/pages/IosControl.js';

function open() {
  return renderScreen(<StrictMode><Routes>
    <Route path="/ios/:serial" element={<IosControl />} />
  </Routes></StrictMode>, { route: '/ios/IOS1' });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ device: { serial: 'IOS1', platform: 'ios', status: 'online', model: 'iPhone' }, activeSession: { id: 'session-1' } });
  api.acquire.mockResolvedValue({ ok: true, sessionId: 'session-1' });
  api.release.mockResolvedValue({ ok: true });
  api.info.mockResolvedValue({ deviceName: 'Test iPhone', missingSections: [] });
  api.accessibility.mockResolvedValue({ voiceOver: false });
});
afterEach(async () => { await new Promise(r => setTimeout(r, 250)); });

describe('iOS control: session lifecycle and errors', () => {
  it('the Accessibility tab opens the VoiceOver read while keeping the active session', async () => {
    const view = open();
    fireEvent.click(await screen.findByRole('button', { name: /^Accessibility$|^Dostępność$/i }));
    expect(await screen.findByRole('switch', { name: /VoiceOver/ })).toBeEnabled();
    expect(api.accessibility).toHaveBeenCalledWith('IOS1', expect.any(AbortSignal));
    expect(api.release).not.toHaveBeenCalled();
    view.unmount();
  });
  it('StrictMode neither releases nor double-acquires the session while opening', async () => {
    const view = open();
    await waitFor(() => expect(api.acquire).toHaveBeenCalledTimes(1));
    await new Promise(r => setTimeout(r, 250));
    expect(api.release).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    view.unmount();
    await waitFor(() => expect(api.release).toHaveBeenCalledWith('IOS1', 'session-1'));
    expect(api.release).toHaveBeenCalledTimes(1);
  });

  it('leaving before acquire finishes releases the late session', async () => {
    const pending = deferred<{ ok: boolean; sessionId: string }>();
    api.acquire.mockReturnValue(pending.promise);
    const view = open();
    await waitFor(() => expect(api.acquire).toHaveBeenCalledOnce());
    view.unmount();
    await act(async () => { pending.resolve({ ok: true, sessionId: 'late-session' }); });
    await waitFor(() => expect(api.release).toHaveBeenCalledWith('IOS1', 'late-session'));
  });

  it('leaving while the device is being read does not start a session', async () => {
    const pending = deferred<{ device: { serial: string } }>();
    api.get.mockReturnValue(pending.promise);
    const view = open();
    await waitFor(() => expect(api.get).toHaveBeenCalledOnce());
    view.unmount();
    await act(async () => { pending.resolve({ device: { serial: 'IOS1' } }); });
    expect(api.acquire).not.toHaveBeenCalled();
    expect(api.release).not.toHaveBeenCalled();
  });

  it.each([
    [409, 'in_use', /in use by another user|używane przez inną osobę/i],
    [401, undefined, /login has expired|logowania wygasła/i],
    [403, undefined, /permission to control|uprawnień do sterowania/i],
    [500, undefined, /server could not start|serwer nie mógł rozpocząć/i],
    [503, undefined, /connection is unavailable|połączenie jest niedostępne/i],
  ])('response %s shows the right refusal reason', async (status, code, message) => {
    api.acquire.mockRejectedValue(new ApiError(status, 'error', { code }));
    const view = open();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    view.unmount();
    await new Promise(r => setTimeout(r, 250));
    expect(api.release).not.toHaveBeenCalled();
  });

  it('after a transient error allows retrying entry', async () => {
    api.acquire.mockRejectedValueOnce(new ApiError(500, 'error'));
    const view = open();
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: /try again|spróbuj ponownie/i }));
    await waitFor(() => expect(api.acquire).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(api.release).not.toHaveBeenCalled();
    view.unmount();
  });
  it('a rotation refusal shows a hint while keeping the active session', async () => {
    api.orientation.mockRejectedValue(new ApiError(409, 'iOS refused', { code: 'rotation_unavailable' }));
    const view = open();
    const button = await screen.findByRole('button', { name: /rotate|obróć/i });
    fireEvent.click(button);
    expect(await screen.findByText(/iOS refused to rotate|iOS odmówił obrotu/i)).toBeInTheDocument();
    expect(api.orientation).toHaveBeenCalledWith('IOS1', 'LANDSCAPE');
    expect(api.release).not.toHaveBeenCalled();
    view.unmount();
  });

  it('a timeout ends loading and allows retrying the info read', async () => {
    api.info.mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'));
    const view = open();
    fireEvent.click(await screen.findByRole('button', { name: /^Device$|^Urządzenie$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/timed out|przekroczono czas/i);
    const refresh = screen.getByRole('button', { name: /refresh|odśwież/i });
    expect(refresh).toBeEnabled();
    fireEvent.click(refresh);
    expect(await screen.findByText('Test iPhone')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    view.unmount();
  });
  it('a partial read shows the available data and a warning', async () => {
    api.info.mockResolvedValue({ deviceName: 'Test iPhone', missingSections: ['storage'] });
    const view = open();
    fireEvent.click(await screen.findByRole('button', { name: /^Device$|^Urządzenie$/i }));
    expect(await screen.findByText('Test iPhone')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/temporarily unavailable|chwilowo niedostępna/i);
    view.unmount();
  });

});
