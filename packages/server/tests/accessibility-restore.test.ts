import { describe, it, expect } from 'vitest';
import {
  accessibilityDiff,
  targetAccessibilityState,
  type AccessibilityState,
} from '../src/services/cleanup.service.js';

/**
 * Restoring accessibility settings after a session.
 *
 * The accessibility tab changes things that persist on the phone: screen
 * reader, font scale, display density. Without restoring them the next person
 * gets a talking phone with no way to know why.
 */
describe('Różnica ustawień dostępności', () => {
  const STATE: AccessibilityState = {
    fontScale: 1.0,
    density: 450,
    colorInversion: false,
    highContrast: false,
    animationsDisabled: false,
    daltonizer: -1,
    darkMode: false,
    talkback: false,
  };

  it('nic nie zwraca, gdy sesja niczego nie zmieniła', () => {
    // An empty diff saves a dozen-odd commands on every release.
    expect(accessibilityDiff(STATE, { ...STATE })).toEqual({});
  });

  it('przywraca wyłączony czytnik ekranu', () => {
    const after = { ...STATE, talkback: true };
    expect(accessibilityDiff(STATE, after)).toEqual({ talkback: false });
  });

  it('przywraca wartość sprzed sesji, nie domyślną Androida', () => {
    // A phone for contrast testing has these settings on deliberately — the
    // farm has no business clearing them during cleanup.
    const baseline = { ...STATE, highContrast: true, fontScale: 1.3 };
    const after = { ...baseline, highContrast: false, fontScale: 1.0 };

    expect(accessibilityDiff(baseline, after)).toEqual({
      highContrast: true,
      fontScale: 1.3,
    });
  });

  it('zbiera wszystkie zmienione ustawienia naraz', () => {
    const after = {
      ...STATE,
      talkback: true,
      density: 200,
      daltonizer: 2,
      darkMode: true,
    };
    expect(accessibilityDiff(STATE, after)).toEqual({
      talkback: false,
      density: 450,
      daltonizer: -1,
      darkMode: false,
    });
  });

  it('nie zgłasza różnicy przy zaokrągleniu skali czcionki', () => {
    // The read comes back as text and parsing can yield 0.9999999; a direct
    // comparison would force restoring the scale after every session.
    expect(accessibilityDiff(STATE, { ...STATE, fontScale: 0.9999999 })).toEqual({});
    expect(accessibilityDiff(STATE, { ...STATE, fontScale: 1.15 })).toEqual({ fontScale: 1.0 });
  });
});


/**
 * Target state on release.
 *
 * The target used to be the snapshot taken at checkout. It sounded fair but it
 * cemented cruft forever: a phone checked out with color inversion on had it
 * recorded as the "existing state", so deliberately turning it off and handing
 * the device back armed it again — round and round, for each next person.
 */
describe('Stan, w jakim oddajemy telefon', () => {
  const DIRTY = {
    fontScale: 1.15,
    colorInversion: true,
    highContrast: true,
    animationsDisabled: true,
    daltonizer: 11,
    talkback: true,
    magnification: true,
    magnificationScale: 8,
    boldText: true,
    extraDim: true,
    captions: true,
    monoAudio: true,
    longPressTimeout: 1500,
    interactionTimeout: 60000,
    densityOverridden: true,
  } as const;

  const CLEAN = {
    fontScale: 1,
    colorInversion: false,
    highContrast: false,
    animationsDisabled: false,
    daltonizer: -1,
    talkback: false,
    magnification: false,
    magnificationScale: 2,
    boldText: false,
    extraDim: false,
    captions: false,
    monoAudio: false,
    longPressTimeout: null,
    interactionTimeout: null,
    densityOverridden: false,
  } as const;

  const EXISTING: AccessibilityState = {
    ...DIRTY,
    density: 380,
    physicalDensity: 450,
    darkMode: true,
    autoRotate: false,
  };

  it('nie wnosi brudu z migawki z powrotem na telefon', () => {
    // The user turned everything off during the session — handing the phone back should leave it so.
    const clean: AccessibilityState = { ...EXISTING, ...CLEAN, density: 450 };
    expect(accessibilityDiff(targetAccessibilityState(EXISTING), clean)).toEqual({});
  });

  it('gasi wszystko, co sesja włączyła', () => {
    const cleanExisting: AccessibilityState = { ...EXISTING, ...CLEAN, density: 450 };
    expect(accessibilityDiff(targetAccessibilityState(cleanExisting), EXISTING)).toEqual({ ...CLEAN });
  });

  it('czyści telefon także wtedy, gdy migawki zabrakło', () => {
    // A failed checkout must not condemn the next person to someone else's screen reader.
    expect(accessibilityDiff(targetAccessibilityState(null), EXISTING)).toEqual({ ...CLEAN });
  });

  it('kasuje nadpisany czas zamiast wpisywać zgadywaną liczbę', () => {
    // `null` means "system default"; writing 500 ms would leave an override on
    // the phone that wasn't there before the session.
    const target = targetAccessibilityState(EXISTING);
    expect(target.longPressTimeout).toBeNull();
    expect(target.interactionTimeout).toBeNull();
  });

  it('rozmiar wyświetlacza wraca do fabrycznego, a nie do zastanego', () => {
    // The provider translates `densityOverridden: false` into `wm density reset`.
    expect(accessibilityDiff(targetAccessibilityState(EXISTING), EXISTING).densityOverridden).toBe(false);
    expect(targetAccessibilityState(EXISTING).density).toBeUndefined();
  });

  it('tryb ciemny i autoobracanie wracają do stanu zastanego', () => {
    // These aren't accessibility features, just phone preferences — nobody
    // asked us to clear them; a rotation from the stream view should only undo itself.
    const after: AccessibilityState = { ...EXISTING, darkMode: false, autoRotate: true };
    const diff = accessibilityDiff(targetAccessibilityState(EXISTING), after);
    expect(diff.darkMode).toBe(true);
    expect(diff.autoRotate).toBe(false);
  });
});
