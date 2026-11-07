import { describe, it, expect } from 'vitest';
import { withPageHost } from '../src/lib/stream-host.js';

describe('Adres strumienia bez hosta', () => {
  it('pusty host dostaje host strony', () => {
    expect(withPageHost('ws://:27906/devices/U/video', '192.168.100.223')).toBe('ws://192.168.100.223:27906/devices/U/video');
    expect(withPageHost('wss://:27906/devices/U/audio', 'farm.local')).toBe('wss://farm.local:27906/devices/U/audio');
    expect(withPageHost('ws://:27906/x', '::1')).toBe('ws://[::1]:27906/x');
  });
  it('adres z hostem zostaje bez zmian', () => {
    expect(withPageHost('ws://10.0.0.5:27906/devices/U/video', 'farm.local')).toBe('ws://10.0.0.5:27906/devices/U/video');
  });
});
