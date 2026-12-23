import { describe, it, expect } from 'vitest';
import { activationPredicate } from '../src/ax-nav.js';

describe('Activating the navigation element (WDA)', () => {
  it('identifier takes precedence over label', () => {
    expect(activationPredicate({ label: 'Kalendarz', identifier: 'iconic-date-header-view' }))
      .toBe('name == "iconic-date-header-view" AND visible == 1');
    expect(activationPredicate({ label: 'FaceTime' })).toBe('label == "FaceTime" AND visible == 1');
  });
  it('quotes and backslashes in the label do not break the predicate', () => {
    expect(activationPredicate({ label: 'Plik "a\\b"' })).toBe('label == "Plik \\"a\\\\b\\"" AND visible == 1');
  });
  it('no focused element - nothing to activate', () => {
    expect(activationPredicate(undefined)).toBeNull();
    expect(activationPredicate({})).toBeNull();
  });
});
