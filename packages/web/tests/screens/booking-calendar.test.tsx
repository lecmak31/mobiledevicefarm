import { describe, it, expect, vi, beforeAll } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderScreen } from '../helpers/render.js';
import BookingCalendar from '../../src/components/booking/BookingCalendar.js';

/**
 * Booking calendar.
 *
 * A timeline with devices in rows. Two things must line up on it: how you
 * recognize a phone and what's currently selected.
 */

const START = new Date('2026-09-10T00:00:00');

/** jsdom doesn't compute layout, and dragging on an axis with no width is meaningless. */
beforeAll(() => {
  Element.prototype.getBoundingClientRect = function () {
    return { left: 0, top: 0, right: 960, bottom: 44, width: 960, height: 44, x: 0, y: 0, toJSON: () => ({}) };
  };
});

const PHONES = [
  { serial: 'RZCX1', model: 'SM-A556B', customName: 'Zakupy' },
  { serial: 'PIX1', model: 'Pixel 10', customName: null },
];

function renderCalendar(props: Record<string, unknown> = {}) {
  return renderScreen(
    <BookingCalendar
      devices={PHONES}
      bookings={[]}
      rangeStart={START}
      days={1}
      currentUserId="u1"
      {...props}
    />
  );
}

describe('Booking calendar', () => {
  it('shows the custom name, model and serial', () => {
    // People recognize a phone by its custom name, but without model and serial
    // you can't tell which hardware it is.
    renderCalendar();
    expect(screen.getByText('Zakupy')).toBeInTheDocument();
    expect(screen.getByText(/SM-A556B/)).toBeInTheDocument();
    expect(screen.getByText('RZCX1')).toBeInTheDocument();
  });

  it('without a custom name shows the model', () => {
    renderCalendar();
    expect(screen.getByText('Pixel 10')).toBeInTheDocument();
  });

  it('draws the selection only on the chosen device', () => {
    const { container } = renderCalendar({
      selection: {
        serial: 'RZCX1',
        start: new Date('2026-09-10T08:00:00'),
        end: new Date('2026-09-10T10:00:00'),
      },
      onSelectionChange: vi.fn(),
    });

    const selections = container.querySelectorAll('.border-brand-navy');
    expect(selections).toHaveLength(1);
    // Eight of twenty-four hours is a third of the day.
    const style = (selections[0] as HTMLElement).style;
    expect(parseFloat(style.left)).toBeCloseTo(33.33, 1);
    expect(parseFloat(style.width)).toBeCloseTo(8.33, 1);
  });

  it('dragging along the axis sets the time slot', () => {
    const change = vi.fn();
    const { container } = renderCalendar({ onSelectionChange: change });
    const track = container.querySelectorAll('[data-tor]')[0];

    // From a quarter to half the day: 06:00 → 12:00.
    fireEvent.pointerDown(track, { clientX: 240, pointerId: 1 });
    fireEvent.pointerMove(track, { clientX: 480, pointerId: 1 });
    fireEvent.pointerUp(track, { pointerId: 1 });

    expect(change).toHaveBeenCalledTimes(1);
    const [serial, from, to] = change.mock.calls[0];
    expect(serial).toBe('RZCX1');
    expect(from.getHours()).toBe(6);
    expect(to.getHours()).toBe(12);
  });

  it('dragging left gives the same interval as dragging right', () => {
    // Dragging left is just as natural — swapping the ends must not yield a
    // negative or empty interval.
    const change = vi.fn();
    const { container } = renderCalendar({ onSelectionChange: change });
    const track = container.querySelectorAll('[data-tor]')[0];

    fireEvent.pointerDown(track, { clientX: 480, pointerId: 1 });
    fireEvent.pointerMove(track, { clientX: 240, pointerId: 1 });
    fireEvent.pointerUp(track, { pointerId: 1 });

    const [, from, to] = change.mock.calls[0];
    expect(from.getHours()).toBe(6);
    expect(to.getHours()).toBe(12);
  });

  it('a click without moving gives an hour, not zero minutes', () => {
    const change = vi.fn();
    const { container } = renderCalendar({ onSelectionChange: change });
    const track = container.querySelectorAll('[data-tor]')[0];

    fireEvent.pointerDown(track, { clientX: 240, pointerId: 1 });
    fireEvent.pointerUp(track, { pointerId: 1 });

    const [, from, to] = change.mock.calls[0];
    expect((to.getTime() - from.getTime()) / 60_000).toBe(60);
  });

  it('a handle changes only its own edge', () => {
    const change = vi.fn();
    const { container } = renderCalendar({
      selection: {
        serial: 'RZCX1',
        start: new Date('2026-09-10T08:00:00'),
        end: new Date('2026-09-10T10:00:00'),
      },
      onSelectionChange: change,
    });

    const handles = container.querySelectorAll('.cursor-ew-resize');
    expect(handles).toHaveLength(2);

    // Right edge to 14:00; the start should stay untouched.
    fireEvent.pointerDown(handles[1], { clientX: 400, pointerId: 1 });
    fireEvent.pointerMove(handles[1], { clientX: 560, pointerId: 1 });
    fireEvent.pointerUp(handles[1], { pointerId: 1 });

    const [, from, to] = change.mock.calls[0];
    expect(from.getHours()).toBe(8);
    expect(to.getHours()).toBe(14);
  });
});
