import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { renderScreen } from '../helpers/render.js';

const api = vi.hoisted(() => ({ accessibility: vi.fn(), setAccessibility: vi.fn(), a11yAudit: vi.fn() }));
const audio = vi.hoisted(() => ({ wanted: [] as boolean[] }));
vi.mock('../../src/lib/api.js', () => ({ iosApi: api, deviceApi: { a11yAudit: vi.fn(), a11yAuditScale: vi.fn() } }));
vi.mock('../../src/components/device/useIosAudio.js', () => ({
  useIosAudio: (_serial: string, on: boolean) => { audio.wanted.push(on); return on ? 'playing' : 'idle'; },
}));
import IosAccessibility from '../../src/components/device/IosAccessibility.js';

beforeEach(() => {
  vi.resetAllMocks();
  audio.wanted = [];
  api.accessibility.mockResolvedValue({ voiceOver: false });
});

const voiceOver = () => screen.findByRole('switch', { name: /VoiceOver/ });
const sound = () => screen.getByRole('switch', { name: /^Phone audio$|^Audio|Dźwięk/i });

/** VoiceOver without sound is useless in the preview — one switch turns on both. */
describe("VoiceOver turns on the phone's audio", () => {
  it('enabling VoiceOver turns audio on, disabling it takes it away', async () => {
    const view = renderScreen(<IosAccessibility serial="IOS1" canControl />);
    await voiceOver();
    api.setAccessibility.mockResolvedValue({ voiceOver: true });
    await act(async () => { fireEvent.click(await voiceOver()); });
    expect(sound()).toBeChecked();
    expect(audio.wanted.at(-1)).toBe(true);
    api.setAccessibility.mockResolvedValue({ voiceOver: false });
    await act(async () => { fireEvent.click(await voiceOver()); });
    expect(sound()).not.toBeChecked();
    view.unmount();
  });

  it('audio turned on manually stays after VoiceOver is disabled', async () => {
    const view = renderScreen(<IosAccessibility serial="IOS1" canControl />);
    await voiceOver();
    fireEvent.click(sound());
    api.setAccessibility.mockResolvedValue({ voiceOver: true });
    await act(async () => { fireEvent.click(await voiceOver()); });
    api.setAccessibility.mockResolvedValue({ voiceOver: false });
    await act(async () => { fireEvent.click(await voiceOver()); });
    expect(sound()).toBeChecked();
    view.unmount();
  });
});
