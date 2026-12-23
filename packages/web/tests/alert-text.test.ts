import { describe, it, expect } from 'vitest';
import { describeAlert, describePeriod } from '../src/lib/alert-text.js';
import { pl } from '../src/lib/i18n/pl.js';
import { en } from '../src/lib/i18n/en.js';
import type { FarmAlert } from '../src/lib/api.js';

/**
 * Alert text.
 *
 * The server used to store a finished sentence at detection time. The effect
 * showed after an hour: "silent for 18 min" still said 18 though the phone had
 * been quiet for 55 minutes. On top of that the sentence was Polish regardless of
 * the UI language. So the text must be built at display time.
 */
function translate(dict: Record<string, string>) {
  return ((key: string, params?: Record<string, string | number>) => {
    let text = dict[key] ?? key;
    for (const [k, v] of Object.entries(params ?? {})) {
      text = text.replace(`{${k}}`, String(v));
    }
    return text;
  }) as never;
}

const t = translate(pl as unknown as Record<string, string>);
const tEn = translate(en as unknown as Record<string, string>);

function alert(over: Partial<FarmAlert> = {}): FarmAlert {
  return {
    id: 'a1',
    kind: 'offline',
    severity: 'critical',
    message: 'zapis z bazy, którego nie powinniśmy pokazywać',
    details: { serial: 'SER1', since: new Date('2026-09-05T20:00:00Z').toISOString() },
    openedAt: new Date('2026-09-05T20:13:00Z').toISOString(),
    serial: 'SER1',
    model: 'SM-A326B',
    ...over,
  };
}

describe('Alert text', () => {
  const now = new Date('2026-09-05T21:08:00Z');

  it('counts time live, not from the moment of detection', () => {
    // The crux of the bug: the DB stored "18 min" and it stayed that way.
    const text = describeAlert(alert(), t, now);

    // 68 minutes of silence shows as a full hour; what matters is that the value
    // grows with time instead of sticking at the "18 min" from detection.
    expect(text).toContain('1 godz.');
    expect(text).not.toContain('18 min');
  });

  it('follows the UI language', () => {
    expect(describeAlert(alert(), t, now)).toContain('nie odzywa się');
    expect(describeAlert(alert(), tEn, now)).toContain('has been silent');
  });

  it('does not show the sentence stored by the server', () => {
    expect(describeAlert(alert(), t, now)).not.toContain('zapis z bazy');
  });

  it('an older entry without a reference point counts from opening', () => {
    // Entries from before this change have no `since` — they should show an
    // understated time, but not a frozen or empty one.
    const text = describeAlert(alert({ details: { serial: 'SER1' } }), t, now);

    expect(text).toContain('55 min');
  });

  it('describes the other kinds from data, not from text', () => {
    expect(
      describeAlert(alert({ kind: 'battery_low', details: { batteryLevel: 8 } }), t, now)
    ).toBe('SM-A326B (SER1): bateria 8% i nie ładuje się');

    expect(
      describeAlert(
        alert({ kind: 'overheating', details: { temperature: 48.53, threshold: 45 } }),
        t,
        now
      )
    ).toBe('SM-A326B (SER1): 48.5°C, powyżej progu 45°C');

    expect(
      describeAlert(
        alert({
          kind: 'session_stuck',
          details: { since: new Date('2026-09-05T09:08:00Z').toISOString(), user: 'tester@example.com' },
        }),
        t,
        now
      )
    ).toBe('SM-A326B (SER1): zajęte od 12 godz. przez tester@example.com');
  });

  it("a provider outage gives the number of phones, not one phone's model", () => {
    // The aggregate alert is technically pinned to the first device but describes
    // the machine — a model name would be misleading here.
    const text = describeAlert(
      alert({
        kind: 'provider_down',
        details: {
          providerId: 'provider-1',
          deviceCount: 12,
          since: new Date('2026-09-05T20:08:00Z').toISOString(),
        },
      }),
      t,
      now
    );

    expect(text).toContain('12');
    expect(text).toContain('1 godz.');
    expect(text).not.toContain('SM-A326B');
  });

  it('waiting for consent says what to do, not what broke', () => {
    // "No signal" sent people hunting for a cable; here it's enough to touch the
    // phone's screen.
    const text = describeAlert(alert({ kind: 'needs_authorization', details: {} }), t, now);

    expect(text).toMatch(/dotknij ekranu/i);
    expect(text).toContain('SM-A326B');
  });

  it('an unknown kind shows the server text instead of nothing', () => {
    // The server can be one deploy ahead; an empty row would be worse than a
    // sentence in one language.
    const text = describeAlert(alert({ kind: 'coś_nowego' as never }), t, now);
    expect(text).toBe('zapis z bazy, którego nie powinniśmy pokazywać');
  });
});

describe('Time interval', () => {
  const now = new Date('2026-09-05T12:00:00Z');
  const before = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

  it('counts minutes up to an hour', () => {
    expect(describePeriod(before(45), t, now)).toBe('45 min');
  });

  it('switches to hours above an hour', () => {
    // "147 min" takes mental division.
    expect(describePeriod(before(147), t, now)).toBe('2 godz.');
  });

  it('counts days above a day', () => {
    expect(describePeriod(before(60 * 50), t, now)).toBe('2 dni');
  });

  it('does not show negative time when clocks drift apart', () => {
    // The browser clock can lag the server's — "-3 min" would look like a farm
    // bug rather than a clock difference.
    expect(describePeriod(new Date(now.getTime() + 180_000), t, now)).toBe('0 min');
  });
});
