import { describe, it, expect } from 'vitest';
import { iosKeyName } from '../src/lib/ios-keys.js';

describe('Klawisze iPhone’a z modyfikatorami (VoiceOver)', () => {
  it('fizyczny klawisz, nie znak — Option na Macu zmienia e.key', () => {
    expect(iosKeyName('ArrowRight')).toBe('right');
    expect(iosKeyName('Space')).toBe('space');
    expect(iosKeyName('KeyH')).toBe('h');
    expect(iosKeyName('Digit5')).toBe('5');
  });
  it('same modyfikatory i nieznane klawisze nie idą na telefon', () => {
    expect(iosKeyName('ControlLeft')).toBeNull();
    expect(iosKeyName('AltLeft')).toBeNull();
    expect(iosKeyName('F5')).toBeNull();
  });
});
