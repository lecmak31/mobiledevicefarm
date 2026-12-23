import { describe, it, expect } from 'vitest';
import {
  buildRange,
  positionOf,
  overlapsRange,
  placeBooking,
} from '../src/components/booking/calendar-layout.js';

/**
 * Placing bookings on the timeline.
 *
 * The one part of the calendar that can be wrong silently: a bar drawn a few
 * percent too far looks plausible but lies about when the device is busy. Types
 * won't catch it, since everything is a number.
 */

const day = (iso: string) => new Date(iso);

describe('buildRange', () => {
  it('starts the range at midnight, regardless of the given hour', () => {
    const { from } = buildRange(day('2026-09-04T15:42:11'), 1);
    expect(from.getHours()).toBe(0);
    expect(from.getMinutes()).toBe(0);
    expect(from.getDate()).toBe(4);
  });

  it('covers exactly as many days as given', () => {
    const { from, to } = buildRange(day('2026-09-04T00:00:00'), 7);
    expect(to.getDate() - from.getDate()).toBe(7);
  });

  it('computes the end by calendar days, not 24-hour periods', () => {
    // Computing the end as start + 7 × 24 h would shift the whole window by an
    // hour at the switch to winter time, and every bar with it.
    // In Poland the switch falls on the night of 25/26 October 2026.
    const { from, to } = buildRange(day('2026-10-24T00:00:00'), 7);
    expect(to.getHours()).toBe(0);
    expect(to.getDate()).toBe(31);
    expect(from.getHours()).toBe(0);
  });
});

describe('positionOf', () => {
  const range = buildRange(day('2026-09-04T00:00:00'), 1);

  it.each([
    ['północ', '2026-09-04T00:00:00', 0],
    ['południe', '2026-09-04T12:00:00', 0.5],
    ['18:00', '2026-09-04T18:00:00', 0.75],
  ])('places %s at the right spot of the day', (_label, iso, expected) => {
    expect(positionOf(range, day(iso))).toBeCloseTo(expected, 5);
  });

  it('clamps moments outside the range to the edge', () => {
    expect(positionOf(range, day('2026-09-01T10:00:00'))).toBe(0);
    expect(positionOf(range, day('2026-09-10T10:00:00'))).toBe(1);
  });

  it('spreads days evenly in the week view', () => {
    const week = buildRange(day('2026-09-07T00:00:00'), 7);
    // The fourth day of the week starts at 3/7 of the width.
    expect(positionOf(week, day('2026-09-10T00:00:00'))).toBeCloseTo(3 / 7, 5);
  });
});

describe('overlapsRange', () => {
  const range = buildRange(day('2026-09-04T00:00:00'), 1);

  it.each([
    ['w środku dnia', '2026-09-04T10:00:00', '2026-09-04T12:00:00', true],
    ['wchodzi z poprzedniego dnia', '2026-09-03T22:00:00', '2026-09-04T02:00:00', true],
    ['wychodzi na następny', '2026-09-04T22:00:00', '2026-09-05T03:00:00', true],
    ['obejmuje cały dzień', '2026-09-01T00:00:00', '2026-09-09T00:00:00', true],
    ['w całości przed', '2026-09-03T10:00:00', '2026-09-03T12:00:00', false],
    ['w całości po', '2026-09-05T10:00:00', '2026-09-05T12:00:00', false],
  ])('%s → %s', (_label, start, end, expected) => {
    expect(overlapsRange(range, day(start), day(end))).toBe(expected);
  });

  it('a booking ending exactly at midnight does not belong to the next day', () => {
    // Intervals are half-open, just like the server's conflict detection.
    const next = buildRange(day('2026-09-05T00:00:00'), 1);
    expect(
      overlapsRange(next, day('2026-09-04T22:00:00'), day('2026-09-05T00:00:00'))
    ).toBe(false);
  });
});

describe('placeBooking', () => {
  const range = buildRange(day('2026-09-04T00:00:00'), 1);

  it('places a booking proportionally within the day', () => {
    const p = placeBooking(range, day('2026-09-04T06:00:00'), day('2026-09-04T12:00:00'));
    expect(p.left).toBeCloseTo(25, 3);
    expect(p.width).toBeCloseTo(25, 3);
    expect(p.continuesBefore).toBe(false);
    expect(p.continuesAfter).toBe(false);
  });

  it('clamps to the range and marks overflow on both sides', () => {
    const p = placeBooking(range, day('2026-09-03T20:00:00'), day('2026-09-05T04:00:00'));
    expect(p.left).toBe(0);
    expect(p.width).toBeCloseTo(100, 3);
    expect(p.continuesBefore).toBe(true);
    expect(p.continuesAfter).toBe(true);
  });

  it('does not let a short booking vanish in the week view', () => {
    // An hour is ~0.6% of a week; without a lower bound the bar would be a fraction of a pixel.
    const week = buildRange(day('2026-09-07T00:00:00'), 7);
    const p = placeBooking(week, day('2026-09-09T10:00:00'), day('2026-09-09T10:15:00'));
    expect(p.width).toBeGreaterThanOrEqual(0.4);
  });

  it('does not inflate the width of bookings that fit with room to spare', () => {
    const week = buildRange(day('2026-09-07T00:00:00'), 7);
    const p = placeBooking(week, day('2026-09-09T00:00:00'), day('2026-09-10T00:00:00'));
    // A day is exactly one seventh of a week.
    expect(p.width).toBeCloseTo(100 / 7, 3);
  });
});
