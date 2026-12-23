import { describe, it, expect } from 'vitest';
import { iosKeyName } from '../src/lib/ios-keys.js';

describe('iPhone keys with modifiers (VoiceOver)', () => {
  it('physical key, not character - Option on a Mac changes e.key', () => {
    expect(iosKeyName('ArrowRight')).toBe('right');
    expect(iosKeyName('Space')).toBe('space');
    expect(iosKeyName('KeyH')).toBe('h');
    expect(iosKeyName('Digit5')).toBe('5');
  });
  it('bare modifiers and unknown keys do not go to the phone', () => {
    expect(iosKeyName('ControlLeft')).toBeNull();
    expect(iosKeyName('AltLeft')).toBeNull();
    expect(iosKeyName('F5')).toBeNull();
  });
});
