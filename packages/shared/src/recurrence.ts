/**
 * Expanding a recurrence rule into concrete slots.
 *
 * Extracted and covered by tests, because date arithmetic is where a bug is
 * silent: a series shifted by an hour after a DST change still looks correct in
 * the list, yet it books the device at the wrong hours.
 */

export const RECURRENCE_PATTERNS = ['daily', 'weekdays', 'weekly'] as const;
export type RecurrencePattern = (typeof RECURRENCE_PATTERNS)[number];

/**
 * Deliberately no monthly pattern. "The 31st every month" has no equivalent in
 * February, and every choice — move to the 28th, skip it, move to March 1st — is
 * arbitrary and surprises the user. Device tests are scheduled daily or weekly
 * anyway.
 */

/** How many occurrences may be generated in a single series. */
export const MAX_OCCURRENCES = 60;

export interface RecurrenceRule {
  pattern: RecurrencePattern;
  /** First occurrence — sets the time and duration of the whole series. */
  startsAt: Date;
  endsAt: Date;
  /** Date the series ends on (the day is included). */
  until: Date;
}

export interface Occurrence {
  startsAt: Date;
  endsAt: Date;
}

/** Adds days keeping the local time — see the DST note below. */
function addDays(date: Date, days: number): Date {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
}

function isWeekend(date: Date): boolean {
  const day = date.getDay();
  return day === 0 || day === 6;
}

/**
 * Expands a rule into a list of slots.
 *
 * Successive occurrences are computed via `setDate`, not by adding 24 hours. On a
 * DST transition a day has 23 or 25 hours, so adding milliseconds would shift the
 * whole series — a "daily at 9:00" booking would start falling at 8:00 or 10:00.
 *
 * The duration of a single occurrence is taken from the first one and carried as
 * a time difference: a two-hour booking must stay two hours even on the day the
 * clock changes.
 */
export function expandRecurrence(rule: RecurrenceRule): Occurrence[] {
  const durationMs = rule.endsAt.getTime() - rule.startsAt.getTime();
  if (durationMs <= 0) return [];

  const occurrences: Occurrence[] = [];
  const step = rule.pattern === 'weekly' ? 7 : 1;

  let cursor = new Date(rule.startsAt);
  let guard = 0;

  // Headroom for iterations skipped by the "weekdays" pattern — without it the
  // series would end prematurely on weekends.
  const maxIterations = MAX_OCCURRENCES * 7 + 14;

  while (cursor <= rule.until && occurrences.length < MAX_OCCURRENCES) {
    if (guard++ > maxIterations) break;

    const skip = rule.pattern === 'weekdays' && isWeekend(cursor);
    if (!skip) {
      occurrences.push({
        startsAt: new Date(cursor),
        endsAt: new Date(cursor.getTime() + durationMs),
      });
    }

    cursor = addDays(cursor, step);
  }

  return occurrences;
}

/** Human-readable description of the rule for logs and messages. */
export function describeRecurrence(rule: RecurrenceRule, count: number): string {
  return `${rule.pattern} × ${count}`;
}
