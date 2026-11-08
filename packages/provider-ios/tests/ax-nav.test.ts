import { describe, it, expect } from 'vitest';
import { activationPredicate } from '../src/ax-nav.js';

describe('Aktywacja elementu z nawigacji (WDA)', () => {
  it('identyfikator ma pierwszeństwo przed etykietą', () => {
    expect(activationPredicate({ label: 'Kalendarz', identifier: 'iconic-date-header-view' }))
      .toBe('name == "iconic-date-header-view" AND visible == 1');
    expect(activationPredicate({ label: 'FaceTime' })).toBe('label == "FaceTime" AND visible == 1');
  });
  it('cudzysłów i ukośnik w etykiecie nie rozbijają zapytania', () => {
    expect(activationPredicate({ label: 'Plik "a\\b"' })).toBe('label == "Plik \\"a\\\\b\\"" AND visible == 1');
  });
  it('bez elementu w fokusie — nic do kliknięcia', () => {
    expect(activationPredicate(undefined)).toBeNull();
    expect(activationPredicate({})).toBeNull();
  });
});
