/**
 * Laying out bookings on the calendar's timeline.
 *
 * Split out from the component because it's the one part of the calendar that can
 * be wrong silently: a bar drawn a few percent too far looks plausible yet lies
 * about when the device is busy.
 */

export interface Range {
  /** Midnight of the range's first day. */
  from: Date;
  /** The first instant past the range. */
  to: Date;
}

export interface Placement {
  /** Left edge as a percentage of the range width. */
  left: number;
  /** Width as a percentage; never smaller than `minWidth`. */
  width: number;
  /** The booking started before the range. */
  continuesBefore: boolean;
  /** The booking ends after the range. */
  continuesAfter: boolean;
}

/** The range end is counted in calendar days, not 24-hour periods — otherwise a
 *  DST change would shift the whole window by an hour. */
export function buildRange(start: Date, days: number): Range {
  const from = new Date(start);
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setDate(to.getDate() + days);
  return { from, to };
}

/** The fraction of the range a moment falls at; out-of-range values are clamped. */
export function positionOf(range: Range, moment: Date): number {
  const total = range.to.getTime() - range.from.getTime();
  const offset = moment.getTime() - range.from.getTime();
  return Math.max(0, Math.min(1, offset / total));
}

/** Whether a booking overlaps the range at all. */
export function overlapsRange(range: Range, start: Date, end: Date): boolean {
  return end > range.from && start < range.to;
}

/**
 * Position and width of the bar. `minWidth` keeps a short booking from shrinking
 * to zero pixels in the week view, where an hour is ~0.6%.
 */
export function placeBooking(
  range: Range,
  start: Date,
  end: Date,
  minWidth = 0.4
): Placement {
  const left = positionOf(range, start);
  const right = positionOf(range, end);
  return {
    left: left * 100,
    width: Math.max((right - left) * 100, minWidth),
    continuesBefore: start < range.from,
    continuesAfter: end > range.to,
  };
}
