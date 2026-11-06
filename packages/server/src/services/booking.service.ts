import { and, eq, lt, lte, gt, ne, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  bookingSeries,
  deviceBookings,
  deviceSessions,
  devices,
} from '../db/schema.js';
import { expandRecurrence } from '@mdf/shared';
import type { RecurrencePattern } from '@mdf/shared';
import { teardownDevice } from './session-teardown.service.js';

/**
 * Device bookings.
 *
 * A booking without enforcement is just a calendar entry — so besides conflict
 * detection there's a scheduler here that, at a booking's start, takes the
 * device away from whoever is holding it ad hoc.
 *
 * Intervals are half-open [startsAt, endsAt): a 10:00–11:00 booking and an
 * 11:00–12:00 one don't conflict.
 */

export type BookingStatus =
  | 'scheduled'
  | 'active'
  | 'completed'
  | 'cancelled'
  | 'expired';

export interface BookingConflict {
  id: string;
  userId: string;
  startsAt: Date;
  endsAt: Date;
}

/**
 * Bookings conflicting with the given window. `ignoreId` skips the booking
 * being edited when checking a reschedule.
 */
export async function findConflicts(
  deviceId: string,
  startsAt: Date,
  endsAt: Date,
  ignoreId?: string
): Promise<BookingConflict[]> {
  const rows = await db
    .select({
      id: deviceBookings.id,
      userId: deviceBookings.userId,
      startsAt: deviceBookings.startsAt,
      endsAt: deviceBookings.endsAt,
    })
    .from(deviceBookings)
    .where(
      and(
        eq(deviceBookings.deviceId, deviceId),
        or(
          eq(deviceBookings.status, 'scheduled'),
          eq(deviceBookings.status, 'active')
        ),
        // Overlap of half-open intervals.
        lt(deviceBookings.startsAt, endsAt),
        gt(deviceBookings.endsAt, startsAt),
        ignoreId ? ne(deviceBookings.id, ignoreId) : undefined
      )
    );

  return rows;
}

/**
 * The booking in effect for a device at a given moment, if any. Used when
 * acquiring a device: within someone else's booking window, nobody else may
 * take it.
 */
export async function findCurrentBooking(
  deviceId: string,
  at: Date = new Date()
) {
  const [row] = await db
    .select()
    .from(deviceBookings)
    .where(
      and(
        eq(deviceBookings.deviceId, deviceId),
        or(
          eq(deviceBookings.status, 'scheduled'),
          eq(deviceBookings.status, 'active')
        ),
        lte(deviceBookings.startsAt, at),
        gt(deviceBookings.endsAt, at)
      )
    )
    .limit(1);

  return row ?? null;
}

/**
 * Ends the active session on a device and releases it.
 *
 * We run cleanup exactly as on an ordinary release — a device taken by a
 * booking must reach the booker clean, otherwise the booking's guarantee is
 * illusory.
 */
async function forceReleaseDevice(deviceId: string, serial: string) {
  const [device] = await db.select({ platform: devices.platform }).from(devices).where(eq(devices.id, deviceId)).limit(1);
  const finish = async (executor: Pick<typeof db, 'select' | 'update'>) => {
    const [session] = await executor
      .select()
      .from(deviceSessions)
      .where(
        and(
          eq(deviceSessions.deviceId, deviceId),
          eq(deviceSessions.status, 'active')
        )
      )
      .limit(1);

    if (!session) return null;

    // The provider is needed to close out the log — we keep it with the device.
    const [device] = await executor
      .select({ providerId: devices.providerId, platform: devices.platform })
      .from(devices)
      .where(eq(devices.id, deviceId))
      .limit(1);

    /**
     * A booking takes the phone mid-work, so the teardown must be complete —
     * this path used to only uninstall apps, without closing the log or
     * restoring accessibility settings. The person who gets the phone at the
     * appointed hour should find it in the same state as after an ordinary
     * release.
     */
    const { cleanup, restoredAccessibility } = await teardownDevice({
      serial,
      sessionId: session.id,
      deviceId: session.deviceId,
      providerId: device?.providerId ?? null,
      metadata: session.metadata ?? null,
      platform: device?.platform,
    });

    const now = new Date();
    await executor
      .update(deviceSessions)
      .set({
        status: 'preempted',
        endedAt: now,
        durationSecs: Math.floor(
          (now.getTime() - session.startedAt.getTime()) / 1000
        ),
        metadata: {
          ...(session.metadata ?? {}),
          ...(cleanup ? { cleanup } : {}),
          ...(restoredAccessibility?.length ? { restoredAccessibility } : {}),
          preemptedByBooking: true,
        },
      })
      .where(eq(deviceSessions.id, session.id));

    await executor
      .update(devices)
      .set({ status: 'online', updatedAt: now })
      .where(eq(devices.id, deviceId));

    return session;
  };
  if (device?.platform === 'ios') return db.transaction(async tx => {
    await tx.select({ id: devices.id }).from(devices).where(eq(devices.id, deviceId)).for('no key update');
    return finish(tx);
  });
  return finish(db);
}

export interface SchedulerReport {
  activated: string[];
  preempted: string[];
  completed: string[];
  expired: string[];
}

/**
 * One scheduler run. Extracted and exported so it can be called in a test
 * without waiting on setInterval.
 */
export async function runBookingScheduler(
  now: Date = new Date()
): Promise<SchedulerReport> {
  const report: SchedulerReport = {
    activated: [],
    preempted: [],
    completed: [],
    expired: [],
  };

  // 1. Bookings whose time has just arrived.
  const due = await db
    .select({
      id: deviceBookings.id,
      deviceId: deviceBookings.deviceId,
      userId: deviceBookings.userId,
      serial: devices.serial,
    })
    .from(deviceBookings)
    .innerJoin(devices, eq(devices.id, deviceBookings.deviceId))
    .where(
      and(
        eq(deviceBookings.status, 'scheduled'),
        lte(deviceBookings.startsAt, now),
        gt(deviceBookings.endsAt, now)
      )
    );

  for (const booking of due) {
    // A device held by someone else goes back to the pool — that's the whole
    // difference between a booking and a calendar entry.
    const [held] = await db
      .select({ userId: deviceSessions.userId })
      .from(deviceSessions)
      .where(
        and(
          eq(deviceSessions.deviceId, booking.deviceId),
          eq(deviceSessions.status, 'active')
        )
      )
      .limit(1);

    if (held && held.userId !== booking.userId) {
      await forceReleaseDevice(booking.deviceId, booking.serial);
      report.preempted.push(booking.id);
    }

    await db
      .update(deviceBookings)
      .set({ status: 'active' })
      .where(eq(deviceBookings.id, booking.id));
    report.activated.push(booking.id);
  }

  // 2. Bookings whose window has passed.
  const finished = await db
    .select({
      id: deviceBookings.id,
      deviceId: deviceBookings.deviceId,
      userId: deviceBookings.userId,
      serial: devices.serial,
    })
    .from(deviceBookings)
    .innerJoin(devices, eq(devices.id, deviceBookings.deviceId))
    .where(
      and(eq(deviceBookings.status, 'active'), lte(deviceBookings.endsAt, now))
    );

  for (const booking of finished) {
    // We close the booker's session — the window ended and the device returns
    // to the pool. We leave someone else's session alone, since it doesn't
    // belong to this booking.
    const [held] = await db
      .select({ userId: deviceSessions.userId })
      .from(deviceSessions)
      .where(
        and(
          eq(deviceSessions.deviceId, booking.deviceId),
          eq(deviceSessions.status, 'active')
        )
      )
      .limit(1);

    if (held && held.userId === booking.userId) {
      await forceReleaseDevice(booking.deviceId, booking.serial);
    }

    await db
      .update(deviceBookings)
      .set({ status: 'completed' })
      .where(eq(deviceBookings.id, booking.id));
    report.completed.push(booking.id);
  }

  // 3. Bookings that slept through their window (e.g. the server was down).
  const missed = await db
    .update(deviceBookings)
    .set({ status: 'expired' })
    .where(
      and(eq(deviceBookings.status, 'scheduled'), lte(deviceBookings.endsAt, now))
    )
    .returning({ id: deviceBookings.id });

  report.expired = missed.map((b) => b.id);

  return report;
}

/** Exported for tests — lets a release be forced without waiting on the scheduler. */
export const __testing = { forceReleaseDevice };

export interface SeriesRequest {
  deviceId: string;
  userId: string;
  pattern: RecurrencePattern;
  startsAt: Date;
  endsAt: Date;
  until: Date;
  note: string | null;
}

export interface SeriesResult {
  seriesId: string;
  created: { id: string; startsAt: Date; endsAt: Date }[];
  /** Slots skipped due to a conflict — noting whose booking is in the way. */
  skipped: { startsAt: Date; endsAt: Date; conflictsWithMine: boolean }[];
}

/**
 * Creates a series of recurring bookings.
 *
 * Slots conflicting with someone else's booking are SKIPPED, not grounds to
 * reject the whole series. One busy Tuesday shouldn't invalidate twenty free
 * slots — the user gets what could be booked, plus a list of what fell through,
 * so they can sort it out or pick another slot.
 *
 * Occurrences are materialized as ordinary bookings, so from then on they're no
 * different from one-off ones: they block device acquisition, show in the
 * calendar, and are picked up by the same scheduler.
 */
export async function createSeries(req: SeriesRequest): Promise<SeriesResult> {
  const occurrences = expandRecurrence({
    pattern: req.pattern,
    startsAt: req.startsAt,
    endsAt: req.endsAt,
    until: req.until,
  });

  const [series] = await db
    .insert(bookingSeries)
    .values({
      deviceId: req.deviceId,
      userId: req.userId,
      pattern: req.pattern,
      startsAt: req.startsAt,
      endsAt: req.endsAt,
      until: req.until,
      note: req.note,
    })
    .returning({ id: bookingSeries.id });

  const created: SeriesResult['created'] = [];
  const skipped: SeriesResult['skipped'] = [];

  for (const occ of occurrences) {
    // We check conflicts one at a time, not in bulk: earlier occurrences of
    // this same series are already in the DB and must be taken into account,
    // should the pattern make them overlap.
    const conflicts = await findConflicts(req.deviceId, occ.startsAt, occ.endsAt);

    if (conflicts.length > 0) {
      skipped.push({
        startsAt: occ.startsAt,
        endsAt: occ.endsAt,
        conflictsWithMine: conflicts.some((c) => c.userId === req.userId),
      });
      continue;
    }

    const [booking] = await db
      .insert(deviceBookings)
      .values({
        deviceId: req.deviceId,
        userId: req.userId,
        startsAt: occ.startsAt,
        endsAt: occ.endsAt,
        note: req.note,
        seriesId: series.id,
      })
      .returning({
        id: deviceBookings.id,
        startsAt: deviceBookings.startsAt,
        endsAt: deviceBookings.endsAt,
      });

    created.push(booking);
  }

  return { seriesId: series.id, created, skipped };
}

/**
 * Cancels the future occurrences of a series.
 *
 * In-progress and finished ones stay untouched: cancelling a booking that has
 * already happened would falsify history, and taking a device away mid-work is
 * worse than leaving one occurrence too many.
 */
export async function cancelSeries(
  seriesId: string,
  from: Date = new Date()
): Promise<number> {
  const cancelled = await db
    .update(deviceBookings)
    .set({ status: 'cancelled' })
    .where(
      and(
        eq(deviceBookings.seriesId, seriesId),
        eq(deviceBookings.status, 'scheduled'),
        gt(deviceBookings.startsAt, from)
      )
    )
    .returning({ id: deviceBookings.id });

  return cancelled.length;
}
