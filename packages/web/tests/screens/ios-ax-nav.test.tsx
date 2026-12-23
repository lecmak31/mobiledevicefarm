import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { renderScreen } from '../helpers/render.js';

const api = vi.hoisted(() => ({ get: vi.fn(), streamTicket: vi.fn(), acquire: vi.fn(), release: vi.fn(), info: vi.fn(), axNav: vi.fn(), key: vi.fn(), tap: vi.fn() }));
vi.mock('../../src/lib/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/lib/api.js')>(),
  deviceApi: { get: api.get, streamTicket: api.streamTicket },
  iosApi: { acquire: api.acquire, release: api.release, info: api.info, axNav: api.axNav, key: api.key, tap: api.tap },
}));
import IosControl from '../../src/pages/IosControl.js';

const MJPEG = 'http://127.0.0.1:27905/devices/IOS1/mjpeg';
beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ device: { serial: 'IOS1', platform: 'ios', status: 'online', model: 'iPhone', streamUrl: MJPEG }, activeSession: { id: 's1' } });
  api.acquire.mockResolvedValue({ ok: true, sessionId: 's1' });
  api.release.mockResolvedValue({ ok: true });
  api.info.mockResolvedValue({ missingSections: [] });
  api.streamTicket.mockResolvedValue({ ticket: 't1', streamUrl: MJPEG, audioStreamUrl: null, videoStreamUrl: null });
  api.key.mockResolvedValue({ ok: true });
});

function open() {
  return renderScreen(<Routes><Route path="/ios/:serial" element={<IosControl />} /></Routes>, { route: '/ios/IOS1' });
}

/** Keyboard navigation over the phone's accessibility elements (Inspector service). */
describe('Navigating iPhone elements', () => {
  it('arrows move between elements, Enter activates, the description is announced; keys do not go to the phone', async () => {
    const descriptions = ['FaceTime, Częste uaktualnienia', 'Kalendarz', 'FaceTime, Częste uaktualnienia'];
    api.axNav.mockImplementation(async (_s: string, action: string) => (action === 'activate' || action === 'off' ? { ok: true } : { description: descriptions.shift() }));
    const view = open();
    const preview = await waitFor(() => { const el = document.querySelector('img[src*="/mjpeg"]'); if (!el) throw new Error('no preview'); return el as HTMLElement; });
    fireEvent.click(screen.getByRole('button', { name: /Navigate elements|Nawigacja po elementach/ }));
    expect(await screen.findByTestId('ax-nav-description')).toHaveTextContent('FaceTime');
    expect(document.activeElement).toBe(preview);           // focused without a tap
    expect(api.tap).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(preview, { key: 'ArrowRight' }); });
    await waitFor(() => expect(screen.getByTestId('ax-nav-description')).toHaveTextContent('Kalendarz'));
    await act(async () => { fireEvent.keyDown(preview, { key: 'Enter' }); });
    await waitFor(() => expect(api.axNav).toHaveBeenCalledWith('IOS1', 'activate'));
    expect(api.key).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(preview, { key: 'Escape' }); });
    expect(api.axNav).toHaveBeenCalledWith('IOS1', 'off');
    expect(screen.queryByTestId('ax-nav-description')).toBeNull();
    // Mode off: arrows go to the phone as keys again.
    await act(async () => { fireEvent.keyDown(preview, { key: 'ArrowRight' }); });
    await waitFor(() => expect(api.key).toHaveBeenCalledWith('IOS1', 'right'));
    view.unmount();
  });
});
