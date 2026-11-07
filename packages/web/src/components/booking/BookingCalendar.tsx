import { useMemo, useState } from 'react';
import { useT } from '../../lib/i18n/index.js';
import type { Booking } from '../../lib/api.js';
import { buildRange, positionOf, overlapsRange, placeBooking } from './calendar-layout.js';

/**
 * Booking calendar as a timeline.
 *
 * Devices in rows, time in columns. This layout answers the question a farm
 * actually asks — "which device is free at 14:00" — and shows overlapping bookings
 * at a glance. A classic month calendar would answer "what's happening on September
 * 17", which nobody asks here, and multi-hour bookings across many devices wouldn't
 * fit in a day cell.
 *
 * Day and week are the same view with a different range length — positions are
 * computed as percentages of the whole window, so one implementation handles both
 * without pixel math or duplicated clamping logic.
 */

/** For a single day, a two-hour tick spacing fits the labels without crowding. */
const HOUR_AXIS_STEP = 2;

export interface CalendarDevice {
  serial: string;
  model: string | null;
  /** Admin-given name — when present, it's how people recognize the phone. */
  customName?: string | null;
}

/** A selection on the axis: the chosen device and time span. */
export interface CalendarSelection {
  serial: string;
  start: Date;
  end: Date;
}

interface BookingCalendarProps {
  devices: CalendarDevice[];
  bookings: Booking[];
  /** Range start — midnight of the first shown day. */
  rangeStart: Date;
  /** How many days the view spans: 1 for day, 7 for week. */
  days: number;
  currentUserId: string | undefined;
  /** Click on a free slot — passes the device and the start hour. */
  onSlotClick?: (serial: string, startsAt: Date) => void;
  /** What the form currently has selected — drawn on the axis as a selection. */
  selection?: CalendarSelection | null;
  /** Changing the selection with the mouse: dragging over empty space or by a handle. */
  onSelectionChange?: (serial: string, start: Date, end: Date) => void;
}

/**
 * Selection step.
 *
 * For a single day, half an hour is the smallest span you can hit with the mouse
 * and that makes sense for a booking. For a week, one pixel is a dozen-odd minutes,
 * so a finer step would give a random result rather than a chosen one.
 */
function minuteStep(days: number): number {
  return days === 1 ? 30 : 60;
}

function addDays(d: Date, n: number): Date {
  const copy = new Date(d);
  copy.setDate(copy.getDate() + n);
  return copy;
}

const STATUS_TONE: Record<string, string> = {
  scheduled: 'bg-brand-navy/85 text-white',
  active: 'bg-ok-surface text-ok-content ring-1 ring-inset ring-ok-border',
  completed: 'bg-content-faint/40 text-content',
  expired: 'bg-warn-surface text-warn-content ring-1 ring-inset ring-warn-border',
};

export default function BookingCalendar({
  devices,
  bookings,
  rangeStart,
  days,
  currentUserId,
  onSlotClick,
  selection = null,
  onSelectionChange,
}: BookingCalendarProps) {
  const t = useT();
  /**
   * Selection while dragging.
   *
   * Kept separate from the form's selection because during mouse movement it
   * changes dozens of times a second — routing that through the form would
   * re-render the whole page instead of a single bar.
   */
  const [dragged, setDragged] = useState<
    { serial: string; fromMin: number; toMin: number; mode: 'new' | 'left' | 'right' } | null
  >(null);

  // The placement math lives in calendar-layout.ts — covered by tests there,
  // because a bar drawn a few percent too far looks plausible yet lies about
  // when the device is busy.
  const range = buildRange(rangeStart, days);
  const { from, to } = range;
  const totalMinutes = (to.getTime() - from.getTime()) / 60_000;

  const rows = useMemo(() => {
    return devices.map((device) => {
      const bars = bookings
        .filter((b) => b.serial === device.serial)
        // Cancelled bookings take no space — showing them would suggest the device is busy.
        .filter((b) => b.status !== 'cancelled')
        .map((b) => ({ booking: b, start: new Date(b.startsAt), end: new Date(b.endsAt) }))
        // A booking can extend past the range on both sides; we care about the
        // part that overlaps the shown window.
        .filter((b) => overlapsRange(range, b.start, b.end))
        .map(({ booking, start, end }) => ({
          booking,
          start,
          end,
          ...placeBooking(range, start, end),
          mine: booking.userId === currentUserId,
        }))
        .sort((a, b) => a.left - b.left);

      return { device, bars };
    });
  }, [devices, bookings, from.getTime(), to.getTime(), currentUserId]);

  const now = new Date();
  const showNowLine = now >= from && now < to;
  const nowLeft = showNowLine ? positionOf(range, now) * 100 : null;

  /** Ticks: hours for a single day, days for a longer range. */
  const ticks = useMemo(() => {
    if (days === 1) {
      return Array.from({ length: 24 / HOUR_AXIS_STEP + 1 }, (_, i) => {
        const hour = i * HOUR_AXIS_STEP;
        return {
          key: `h${hour}`,
          position: (hour / 24) * 100,
          label: String(hour).padStart(2, '0'),
          major: hour === 0 || hour === 24,
        };
      });
    }

    return Array.from({ length: days + 1 }, (_, i) => {
      const date = addDays(from, i);
      return {
        key: `d${i}`,
        position: (i / days) * 100,
        label:
          i < days
            ? date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })
            : '',
        major: true,
      };
    });
  }, [days, from.getTime()]);

  /**
   * A grid finer than the labeled ticks.
   *
   * Labels every two hours don't translate into "where is 15:00" — the eye has to
   * guess half the gap. Lines every hour (every six for a week) can be counted by
   * eye and don't clutter the background, since they're lighter than the labeled
   * lines.
   */
  const grid = useMemo(() => {
    const gridStep = days === 1 ? 60 : 360;
    const lines: number[] = [];
    for (let m = gridStep; m < totalMinutes; m += gridStep) {
      lines.push((m / totalMinutes) * 100);
    }
    return lines;
  }, [days, totalMinutes]);

  const fmtTime = (d: Date) =>
    d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const fmtDateTime = (d: Date) =>
    days === 1
      ? fmtTime(d)
      : d.toLocaleString(undefined, {
          day: '2-digit',
          month: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        });

  if (devices.length === 0) {
    return (
      <div className="p-4 text-sm text-content-muted">{t('calendar.noDevices')}</div>
    );
  }

  /**
   * Converts a click on the bar into the start of an hour within the range. For a
   * week, one pixel is a dozen-odd minutes, so rounding down to a whole hour gives
   * a predictable result instead of a random minute.
   */
  const step = minuteStep(days);

  /** Pointer position on the axis, in minutes from the range start, snapped to the step. */
  function minutesFromEvent(e: React.PointerEvent<HTMLDivElement>, element: HTMLElement): number {
    const rect = element.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    return Math.round((ratio * totalMinutes) / step) * step;
  }

  function atTime(minutes: number): Date {
    return new Date(from.getTime() + minutes * 60_000);
  }

  function startDrag(
    e: React.PointerEvent<HTMLDivElement>,
    serial: string,
    mode: 'new' | 'left' | 'right'
  ) {
    if (!onSelectionChange) return;
    const tor = e.currentTarget.closest('[data-tor]') as HTMLElement | null;
    if (!tor) return;

    e.preventDefault();
    e.stopPropagation();
    // Pointer capture: movement outside the bar should keep driving the selection,
    // otherwise dragging breaks the moment you leave the row. Called conditionally:
    // pointer capture is a convenience, not a requirement, and outside a browser
    // (jsdom in tests) the method doesn't exist.
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);

    const point = minutesFromEvent(e, tor);
    const currentOnes =
      selection && selection.serial === serial
        ? {
            od: Math.round((selection.start.getTime() - from.getTime()) / 60_000),
            do: Math.round((selection.end.getTime() - from.getTime()) / 60_000),
          }
        : null;

    if (mode === 'new' || !currentOnes) {
      // Start with a zero-width span so a click can be told apart from a one-step
      // drag — a click should yield an hour, not half of one.
      setDragged({ serial, fromMin: point, toMin: point, mode: 'new' });
    } else {
      setDragged({ serial, fromMin: currentOnes.od, toMin: currentOnes.do, mode });
    }
  }

  function onDrag(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragged) return;
    const tor = e.currentTarget.closest('[data-tor]') as HTMLElement | null;
    if (!tor) return;
    const point = minutesFromEvent(e, tor);

    setDragged((p) => {
      if (!p) return p;
      if (p.mode === 'left') return { ...p, fromMin: Math.min(point, p.toMin - step) };
      if (p.mode === 'right') return { ...p, toMin: Math.max(point, p.fromMin + step) };
      return { ...p, toMin: point };
    });
  }

  function endDrag() {
    if (!dragged || !onSelectionChange) return setDragged(null);

    let { fromMin, toMin } = dragged;
    // Dragging left is just as natural as dragging right.
    if (toMin < fromMin) [fromMin, toMin] = [toMin, fromMin];
    // A bare click with no movement should yield a sensible span, not zero minutes.
    if (toMin - fromMin < step) toMin = fromMin + Math.max(step, 60);

    onSelectionChange(dragged.serial, atTime(fromMin), atTime(toMin));
    setDragged(null);
  }

  /** The selection to draw: the drag one wins over the form one. */
  function selectionFor(serial: string): { left: number; width: number } | null {
    let fromMin: number | null = null;
    let toMin: number | null = null;

    if (dragged && dragged.serial === serial) {
      fromMin = Math.min(dragged.fromMin, dragged.toMin);
      toMin = Math.max(dragged.fromMin, dragged.toMin);
    } else if (selection && selection.serial === serial) {
      fromMin = (selection.start.getTime() - from.getTime()) / 60_000;
      toMin = (selection.end.getTime() - from.getTime()) / 60_000;
    }

    if (fromMin === null || toMin === null) return null;
    // A selection reaching past the view is clamped to the window rather than stretching it.
    const left = Math.max(0, (fromMin / totalMinutes) * 100);
    const right = Math.min(100, (toMin / totalMinutes) * 100);
    if (right <= 0 || left >= 100) return null;
    return { left, width: right - left };
  }

  function handleTrackClick(e: React.MouseEvent<HTMLDivElement>, serial: string) {
    if (!onSlotClick) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const minutes = Math.floor((ratio * totalMinutes) / 60) * 60;
    onSlotClick(serial, new Date(from.getTime() + minutes * 60_000));
  }

  return (
    <div className="overflow-x-auto">
      <div className={days === 1 ? 'min-w-[720px]' : 'min-w-[900px]'}>
        {/* Timeline */}
        <div className="flex text-[10px] text-content-faint select-none">
          <div className="w-40 flex-shrink-0" />
          <div className="relative flex-1 h-5">
            {ticks.map((tick) => (
              <span
                key={tick.key}
                className={
                  days === 1
                    ? 'absolute -translate-x-1/2'
                    : // Day labels describe a span, not a point — we place them at
                      // the day's left edge, not the tick's center.
                      'absolute pl-1'
                }
                style={{ left: `${tick.position}%` }}
              >
                {tick.label}
              </span>
            ))}
          </div>
        </div>

        {rows.map(({ device, bars }) => (
          <div key={device.serial} className="flex items-center border-t border-border-subtle">
            <div className="w-40 flex-shrink-0 py-2 pr-2">
              {/*
                Custom name first, because it's how people recognize the phone
                ("the regression one"), with model and serial below — without them
                you can't tell which unit it is when nobody has named it yet or two
                phones sound alike.
              */}
              <div className="text-xs font-medium text-content truncate">
                {device.customName || device.model || device.serial}
              </div>
              <div className="text-[10px] text-content-faint truncate">
                {device.customName && device.model ? `${device.model} · ` : ''}
                <span className="font-mono">{device.serial}</span>
              </div>
            </div>

            <div
              data-tor
              className={`relative flex-1 h-11 bg-surface-raised select-none ${
                onSelectionChange || onSlotClick ? 'cursor-pointer' : ''
              }`}
              onClick={(e) => (onSelectionChange ? undefined : handleTrackClick(e, device.serial))}
              onPointerDown={(e) => startDrag(e, device.serial, 'new')}
              onPointerMove={onDrag}
              onPointerUp={endDrag}
              onPointerCancel={() => setDragged(null)}
              title={bars.length === 0 ? t('calendar.freeAllDay') : undefined}
            >
              {/* Grid under everything — it should help read the axis, not
                  compete for attention with the bookings. */}
              {grid.map((pos) => (
                <div
                  key={`s${pos}`}
                  className="absolute top-0 bottom-0 border-l border-border-subtle pointer-events-none"
                  style={{ left: `${pos}%` }}
                />
              ))}

              {ticks.slice(1, -1).map((tick) => (
                <div
                  key={tick.key}
                  // Labeled lines must stand out from the hourly grid, otherwise
                  // the axis is uniformly gray and tells you nothing.
                  className={`absolute top-0 bottom-0 border-l ${
                    tick.major ? 'border-border-strong' : 'border-border-strong/60'
                  }`}
                  style={{ left: `${tick.position}%` }}
                />
              ))}

              {bars.map(({ booking, start, end, left, width, continuesBefore, continuesAfter, mine }) => (
                <div
                  key={booking.id}
                  className={`absolute top-1.5 bottom-1.5 rounded px-1 flex items-center overflow-hidden
                    text-[10px] leading-none
                    ${STATUS_TONE[booking.status] ?? 'bg-content-faint/40 text-content'}
                    ${mine ? 'ring-2 ring-brand-red ring-inset' : ''}
                    ${continuesBefore ? 'rounded-l-none' : ''}
                    ${continuesAfter ? 'rounded-r-none' : ''}`}
                  style={{ left: `${left}%`, width: `${width}%` }}
                  title={[
                    t('calendar.bookingTooltip', {
                      name: booking.userName || booking.userEmail,
                      from: fmtDateTime(start),
                      to: fmtDateTime(end),
                    }),
                    booking.note,
                    continuesBefore ? t('calendar.continuesBefore') : null,
                    continuesAfter ? t('calendar.continuesAfter') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  // Clicking a booking should not start a new one at that spot.
                  onClick={(e) => e.stopPropagation()}
                >
                  {/* In the week view bars can be narrower than a single letter —
                      the label appears only when there's room for it. */}
                  {width > 4 && (
                    <span className="truncate">
                      {mine ? t('bookings.mine') : booking.userName || booking.userEmail}
                    </span>
                  )}
                </div>
              ))}

              {(() => {
                const selection = selectionFor(device.serial);
                if (!selection) return null;
                return (
                  <div
                    className="absolute top-0.5 bottom-0.5 rounded border-2 border-brand-navy bg-brand-navy/15 pointer-events-none"
                    style={{ left: `${selection.left}%`, width: `${selection.width}%` }}
                  >
                    {/*
                      The handles capture the pointer even though the selection
                      itself lets it through: dragging an edge should resize the
                      span, while dragging the middle starts a new one, like in a
                      mail calendar.
                    */}
                    {onSelectionChange && (
                      <>
                        <div
                          className="absolute -left-1 top-0 bottom-0 w-2 cursor-ew-resize pointer-events-auto"
                          onPointerDown={(e) => startDrag(e, device.serial, 'left')}
                          onPointerMove={onDrag}
                          onPointerUp={endDrag}
                        />
                        <div
                          className="absolute -right-1 top-0 bottom-0 w-2 cursor-ew-resize pointer-events-auto"
                          onPointerDown={(e) => startDrag(e, device.serial, 'right')}
                          onPointerMove={onDrag}
                          onPointerUp={endDrag}
                        />
                      </>
                    )}
                  </div>
                );
              })()}

              {nowLeft !== null && (
                <div
                  className="absolute top-0 bottom-0 w-px bg-brand-red pointer-events-none"
                  style={{ left: `${nowLeft}%` }}
                  title={t('calendar.now')}
                />
              )}
            </div>
          </div>
        ))}

        {(onSelectionChange || onSlotClick) && (
          <p className="text-[10px] text-content-faint mt-2">
            {t(onSelectionChange ? 'calendar.dragHint' : 'calendar.slotHint')}
          </p>
        )}
      </div>
    </div>
  );
}
