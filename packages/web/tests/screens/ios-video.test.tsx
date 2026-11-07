import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { renderScreen } from '../helpers/render.js';

const api = vi.hoisted(() => ({ get: vi.fn(), streamTicket: vi.fn(), acquire: vi.fn(), release: vi.fn(), info: vi.fn() }));
vi.mock('../../src/lib/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/lib/api.js')>(),
  deviceApi: { get: api.get, streamTicket: api.streamTicket },
  iosApi: { acquire: api.acquire, release: api.release, info: api.info },
}));
import IosControl from '../../src/pages/IosControl.js';

/** A WebSocket the test drives by hand. */
class FakeSocket {
  static last: FakeSocket | null = null;
  binaryType = '';
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) { FakeSocket.last = this; }
  close() {}
}

const MJPEG = 'http://127.0.0.1:27905/devices/IOS1/mjpeg';
const VIDEO = 'ws://10.0.0.5:27906/devices/IOS1/video';

function open() {
  return renderScreen(<Routes><Route path="/ios/:serial" element={<IosControl />} /></Routes>, { route: '/ios/IOS1' });
}

beforeEach(() => {
  vi.clearAllMocks();
  FakeSocket.last = null;
  api.get.mockResolvedValue({ device: { serial: 'IOS1', platform: 'ios', status: 'online', model: 'iPhone', streamUrl: MJPEG }, activeSession: { id: 's1' } });
  api.acquire.mockResolvedValue({ ok: true, sessionId: 's1' });
  api.release.mockResolvedValue({ ok: true });
  api.info.mockResolvedValue({ missingSections: [] });
  api.streamTicket.mockResolvedValue({ ticket: 't1', streamUrl: MJPEG, audioStreamUrl: null, videoStreamUrl: VIDEO });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('Podgląd iPhone’a: H.264 z kabla, MJPEG w zapasie', () => {
  it('z WebCodecs i adresem H.264 — kanwa z obrazem z telefonu, nie MJPEG', async () => {
    vi.stubGlobal('VideoDecoder', class { state = 'unconfigured'; configure() {} close() {} });
    vi.stubGlobal('WebSocket', FakeSocket);
    const view = open();
    expect(await screen.findByTestId('ios-video')).toBeInTheDocument();
    expect(FakeSocket.last?.url).toBe(`${VIDEO}?ticket=t1&r=0`);
    expect(document.querySelector(`img[src^="${MJPEG}"]`)).toBeNull();
    view.unmount();
  });

  it('gdy strumień H.264 się zerwie — wraca do MJPEG z nowym biletem', async () => {
    vi.stubGlobal('VideoDecoder', class { state = 'unconfigured'; configure() {} close() {} });
    vi.stubGlobal('WebSocket', FakeSocket);
    const view = open();
    await screen.findByTestId('ios-video');
    api.streamTicket.mockResolvedValue({ ticket: 't2', streamUrl: MJPEG, audioStreamUrl: null, videoStreamUrl: VIDEO });
    await act(async () => { FakeSocket.last?.onclose?.(); });
    await waitFor(() => expect(document.querySelector('img[src*="ticket=t2"]')).not.toBeNull());
    expect(screen.queryByTestId('ios-video')).toBeNull();
    view.unmount();
  });

  it('przeglądarka bez WebCodecs (np. http spoza localhosta) — od razu MJPEG', async () => {
    const view = open();
    await waitFor(() => expect(document.querySelector(`img[src^="${MJPEG}"]`)).not.toBeNull());
    expect(screen.queryByTestId('ios-video')).toBeNull();
    view.unmount();
  });

  it('provider bez przechwytywania (brak adresu H.264) — MJPEG', async () => {
    vi.stubGlobal('VideoDecoder', class {});
    api.streamTicket.mockResolvedValue({ ticket: 't1', streamUrl: MJPEG, audioStreamUrl: null, videoStreamUrl: null });
    const view = open();
    await waitFor(() => expect(document.querySelector(`img[src^="${MJPEG}"]`)).not.toBeNull());
    view.unmount();
  });
});
