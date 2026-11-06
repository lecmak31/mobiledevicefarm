import { describe, it, expect } from 'vitest';
import {
  expandRecurrence,
  MAX_OCCURRENCES,
  type RecurrenceRule,
} from '../src/recurrence.js';

/**
 * Expanding a recurrence rule.
 *
 * Date arithmetic is where a bug stays silent: a series shifted
 * by an hour after a DST change still looks right in the list, yet books
 * the device at the wrong hours.
 */

const at = (iso: string) => new Date(iso);

function rule(over: Partial<RecurrenceRule> = {}): RecurrenceRule {
  return {
    pattern: 'daily',
    startsAt: at('2026-09-07T09:00:00'), // Monday
    endsAt: at('2026-09-07T11:00:00'),
    until: at('2026-09-11T23:59:59'), // Friday
    ...over,
  };
}

const times = (occ: { startsAt: Date }[]) =>
  occ.map((o) => `${o.startsAt.getDate()}.${o.startsAt.getMonth() + 1} ${o.startsAt.getHours()}:00`);

describe('wzorzec dzienny', () => {
  it('generuje wystąpienie na każdy dzień włącznie z dniem końcowym', () => {
    const occ = expandRecurrence(rule());
    expect(occ).toHaveLength(5);
    expect(times(occ)).toEqual([
      '7.9 9:00',
      '8.9 9:00',
      '9.9 9:00',
      '10.9 9:00',
      '11.9 9:00',
    ]);
  });

  it('zachowuje długość każdego wystąpienia', () => {
    const occ = expandRecurrence(rule());
    for (const o of occ) {
      expect(o.endsAt.getTime() - o.startsAt.getTime()).toBe(2 * 3_600_000);
    }
  });
});

describe('wzorzec dni robocze', () => {
  it('pomija sobotę i niedzielę', () => {
    const occ = expandRecurrence(
      rule({ pattern: 'weekdays', until: at('2026-09-15T23:59:59') })
    );
    // Sep 7-11 is Mon-Fri, 12-13 weekend, 14-15 Mon-Tue.
    expect(times(occ)).toEqual([
      '7.9 9:00',
      '8.9 9:00',
      '9.9 9:00',
      '10.9 9:00',
      '11.9 9:00',
      '14.9 9:00',
      '15.9 9:00',
    ]);
  });

  it('nie kończy serii przedwcześnie na weekendzie', () => {
    // A series starting on Friday must skip the weekend, not stop.
    const occ = expandRecurrence(
      rule({
        pattern: 'weekdays',
        startsAt: at('2026-09-11T09:00:00'), // Friday
        endsAt: at('2026-09-11T10:00:00'),
        until: at('2026-09-14T23:59:59'), // Monday
      })
    );
    expect(times(occ)).toEqual(['11.9 9:00', '14.9 9:00']);
  });
});

describe('wzorzec tygodniowy', () => {
  it('trzyma się tego samego dnia tygodnia', () => {
    const occ = expandRecurrence(
      rule({ pattern: 'weekly', until: at('2026-10-05T23:59:59') })
    );
    expect(times(occ)).toEqual(['7.9 9:00', '14.9 9:00', '21.9 9:00', '28.9 9:00', '5.10 9:00']);
    for (const o of occ) expect(o.startsAt.getDay()).toBe(1); // Monday
  });
});

describe('zmiana czasu', () => {
  it('utrzymuje godzinę lokalną przy przejściu na czas zimowy', () => {
    // In Poland the change falls on the night of 24/25 Oct 2026. If the next
    // occurrences were computed by adding 24h, a "daily at 9:00" series
    // would start landing at 8:00 after the change.
    const occ = expandRecurrence(
      rule({
        startsAt: at('2026-10-23T09:00:00'),
        endsAt: at('2026-10-23T11:00:00'),
        until: at('2026-10-27T23:59:59'),
      })
    );
    expect(occ).toHaveLength(5);
    for (const o of occ) {
      expect(o.startsAt.getHours()).toBe(9);
    }
  });

  it('utrzymuje godzinę lokalną przy przejściu na czas letni', () => {
    // Zmiana w nocy 28/29 marca 2026.
    const occ = expandRecurrence(
      rule({
        startsAt: at('2026-03-27T09:00:00'),
        endsAt: at('2026-03-27T10:00:00'),
        until: at('2026-03-31T23:59:59'),
      })
    );
    expect(occ).toHaveLength(5);
    for (const o of occ) expect(o.startsAt.getHours()).toBe(9);
  });

  it('utrzymuje długość wystąpienia w dobie ze zmianą czasu', () => {
    const occ = expandRecurrence(
      rule({
        startsAt: at('2026-10-24T09:00:00'),
        endsAt: at('2026-10-24T11:00:00'),
        until: at('2026-10-26T23:59:59'),
      })
    );
    for (const o of occ) {
      expect(o.endsAt.getTime() - o.startsAt.getTime()).toBe(2 * 3_600_000);
    }
  });
});

describe('granice', () => {
  it('zwraca jedno wystąpienie, gdy koniec przypada tego samego dnia', () => {
    expect(expandRecurrence(rule({ until: at('2026-09-07T23:59:59') }))).toHaveLength(1);
  });

  it('nie zwraca nic, gdy koniec serii jest przed jej początkiem', () => {
    expect(expandRecurrence(rule({ until: at('2026-09-01T00:00:00') }))).toHaveLength(0);
  });

  it('nie zwraca nic dla wystąpienia o zerowej długości', () => {
    expect(
      expandRecurrence(rule({ endsAt: at('2026-09-07T09:00:00') }))
    ).toHaveLength(0);
  });

  it('nie przekracza limitu wystąpień mimo odległej daty końca', () => {
    // Without a cap, "daily for a year" would create 365 bookings in one
    // click - and as many rows to clean up after a mistake.
    const occ = expandRecurrence(rule({ until: at('2030-01-01T00:00:00') }));
    expect(occ).toHaveLength(MAX_OCCURRENCES);
  });
});
