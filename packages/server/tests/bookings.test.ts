import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import {
  users,
  devices,
  deviceSessions,
  deviceBookings,
  auditLogs,
} from '../src/db/schema.js';
import { runBookingScheduler } from '../src/services/booking.service.js';

const HOUR = 3_600_000;

describe('Device bookings', () => {
  let app: FastifyInstance;
  let tokenA: string;
  let tokenB: string;
  let userIdA: string;
  let userIdB: string;
  let deviceId: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  async function registerAndLogin(email: string) {
    await createUser({ email, name: email, password: 'securePassword123' });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: 'securePassword123' },
    });
    return JSON.parse(res.body).accessToken as string;
  }

  beforeEach(async () => {
    await resetDatabase();

    tokenA = await registerAndLogin('a@example.com');
    tokenB = await registerAndLogin('b@example.com');

    const all = await db.select({ id: users.id, email: users.email }).from(users);
    userIdA = all.find((u) => u.email === 'a@example.com')!.id;
    userIdB = all.find((u) => u.email === 'b@example.com')!.id;

    const [device] = await db
      .insert(devices)
      .values({
      poolId: await commonPoolId(),
        serial: 'TEST123',
        platform: 'android',
        status: 'online',
        streamUrl: 'ws://localhost:7400',
      })
      .returning({ id: devices.id });
    deviceId = device.id;
  });

  const book = (token: string, startsAt: Date, endsAt: Date, note?: string) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/bookings',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        serial: 'TEST123',
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        note,
      },
    });

  const acquire = (token: string) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${token}` },
    });

  /** Inserts a booking directly so we can test windows in the past. */
  async function seedBooking(
    userId: string,
    startsAt: Date,
    endsAt: Date,
    status = 'scheduled'
  ) {
    const [b] = await db
      .insert(deviceBookings)
      .values({ deviceId, userId, startsAt, endsAt, status })
      .returning({ id: deviceBookings.id });
    return b.id;
  }

  describe('creating', () => {
    it('creates a booking for a free slot', async () => {
      const start = new Date(Date.now() + HOUR);
      const res = await book(tokenA, start, new Date(start.getTime() + HOUR));

      expect(res.statusCode).toBe(201);
      expect(JSON.parse(res.body).booking.status).toBe('scheduled');
    });

    it('rejects an overlapping booking and says whose it is', async () => {
      const start = new Date(Date.now() + HOUR);
      await book(tokenA, start, new Date(start.getTime() + 2 * HOUR));

      const res = await book(
        tokenB,
        new Date(start.getTime() + HOUR),
        new Date(start.getTime() + 3 * HOUR)
      );

      expect(res.statusCode).toBe(409);
      const body = JSON.parse(res.body);
      expect(body.conflicts).toHaveLength(1);
      expect(body.conflicts[0].mine).toBe(false);
    });

    it('allows booking adjacent windows', async () => {
      // Intervals are half-open, so 10–11 and 11–12 don't collide.
      const start = new Date(Date.now() + HOUR);
      const mid = new Date(start.getTime() + HOUR);
      await book(tokenA, start, mid);

      const res = await book(tokenB, mid, new Date(mid.getTime() + HOUR));
      expect(res.statusCode).toBe(201);
    });

    /**
     * Full table of two-interval arrangements; the existing booking occupies
     * 10–12 (measured from `base`). Intervals are HALF-OPEN [start, end):
     * touching an edge isn't a collision, overlapping the interior is. Guards
     * against an off-by-one in the `lt`/`lte` comparison.
     */
    describe.each([
      ['ends before the start', 6, 8, false],
      ['ends exactly at the start', 8, 10, false],
      ['overlaps the start', 9, 11, true],
      ['starts exactly at the start', 10, 11, true],
      ['fits inside', 10.5, 11.5, true],
      ['is identical', 10, 12, true],
      ['covers the whole existing one', 9, 13, true],
      ['overlaps the end', 11, 13, true],
      ['ends exactly at the end', 11, 12, true],
      ['starts exactly at the end', 12, 14, false],
      ['starts after the end', 14, 16, false],
    ])('new booking that %s', (_label, fromH, toH, shouldConflict) => {
      it(shouldConflict ? 'is rejected' : 'is accepted', async () => {
        // Base pushed into the future so no variant lands in the past.
        const base = new Date(Date.now() + 24 * HOUR);
        base.setMinutes(0, 0, 0);

        const at = (h: number) => new Date(base.getTime() + h * HOUR);

        await book(tokenA, at(10), at(12));
        const res = await book(tokenB, at(fromH), at(toH));

        expect(res.statusCode).toBe(shouldConflict ? 409 : 201);
      });
    });

    it('sees no conflict between different devices', async () => {
      // The same hour on two phones isn't a collision — without this check
      // the farm would let you reserve only one device at a time.
      await db.insert(devices).values({
      poolId: await commonPoolId(),
      poolId: await commonPoolId(),
        serial: 'DRUGIE',
        platform: 'android',
        model: 'Inny',
        status: 'online',
        streamUrl: 'ws://localhost:7401',
      });

      const start = new Date(Date.now() + 24 * HOUR);
      const end = new Date(start.getTime() + 2 * HOUR);

      await book(tokenA, start, end);

      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/bookings',
        headers: { authorization: `Bearer ${tokenB}` },
        payload: {
          serial: 'DRUGIE',
          startsAt: start.toISOString(),
          endsAt: end.toISOString(),
        },
      });

      expect(res.statusCode).toBe(201);
    });

    it('reports all conflicting bookings, not just the first', async () => {
      // The user should see the full picture — who to coordinate with or how
      // to move the slot.
      const base = new Date(Date.now() + 24 * HOUR);
      base.setMinutes(0, 0, 0);
      const at = (h: number) => new Date(base.getTime() + h * HOUR);

      await book(tokenA, at(10), at(11));
      await book(tokenA, at(12), at(13));

      const res = await book(tokenB, at(9), at(14));

      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body).conflicts).toHaveLength(2);
    });

    it('sees no conflict with a completed booking', async () => {
      // Status 'completed' means a window that has passed — it must not block
      // anything in the future.
      const start = new Date(Date.now() + 24 * HOUR);
      await seedBooking(
        userIdB,
        start,
        new Date(start.getTime() + 2 * HOUR),
        'completed'
      );

      const res = await book(tokenA, start, new Date(start.getTime() + 2 * HOUR));
      expect(res.statusCode).toBe(201);
    });

    it('sees no conflict with an expired booking', async () => {
      const start = new Date(Date.now() + 24 * HOUR);
      await seedBooking(
        userIdB,
        start,
        new Date(start.getTime() + 2 * HOUR),
        'expired'
      );

      const res = await book(tokenA, start, new Date(start.getTime() + 2 * HOUR));
      expect(res.statusCode).toBe(201);
    });

    it('sees a conflict with an active booking', async () => {
      // Status 'active' is a booking picked up by the scheduler — it must
      // block the same as 'scheduled'.
      const start = new Date(Date.now() + 24 * HOUR);
      await seedBooking(
        userIdB,
        start,
        new Date(start.getTime() + 2 * HOUR),
        'active'
      );

      const res = await book(tokenA, start, new Date(start.getTime() + 2 * HOUR));
      expect(res.statusCode).toBe(409);
    });

    it('rejects a slot in the past', async () => {
      const res = await book(
        tokenA,
        new Date(Date.now() - 3 * HOUR),
        new Date(Date.now() - 2 * HOUR)
      );
      expect(res.statusCode).toBe(400);
      // The UI translates the code; the sentence stays for older clients.
      expect(JSON.parse(res.body)).toMatchObject({
        code: 'booking_in_past',
        error: 'Nie można rezerwować terminu w przeszłości',
      });
    });

    it('rejects an end before the start', async () => {
      const start = new Date(Date.now() + 2 * HOUR);
      const res = await book(tokenA, start, new Date(start.getTime() - HOUR));
      expect(res.statusCode).toBe(400);
    });

    it('rejects a booking longer than the limit', async () => {
      const start = new Date(Date.now() + HOUR);
      const res = await book(tokenA, start, new Date(start.getTime() + 48 * HOUR));
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).error).toContain('dłuższa');
      expect(JSON.parse(res.body).code).toBe('booking_too_long');
      expect(JSON.parse(res.body).params.maxHours).toEqual(expect.any(Number));
    });

    it('does not treat a cancelled booking as a conflict', async () => {
      const start = new Date(Date.now() + HOUR);
      const end = new Date(start.getTime() + HOUR);
      const created = await book(tokenA, start, end);
      const id = JSON.parse(created.body).booking.id;

      await app.inject({
        method: 'DELETE',
        url: `/api/v1/bookings/${id}`,
        headers: { authorization: `Bearer ${tokenA}` },
      });

      expect((await book(tokenB, start, end)).statusCode).toBe(201);
    });
  });

  describe('time window for the calendar', () => {
    it('returns bookings overlapping the given window', async () => {
      const start = new Date(Date.now() + HOUR);
      await book(tokenA, start, new Date(start.getTime() + HOUR), 'w oknie');

      const from = new Date(Date.now() - HOUR).toISOString();
      const to = new Date(Date.now() + 4 * HOUR).toISOString();
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/bookings?from=${from}&to=${to}`,
        headers: { authorization: `Bearer ${tokenA}` },
      });

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).bookings).toHaveLength(1);
    });

    it('skips bookings outside the window', async () => {
      const start = new Date(Date.now() + 10 * HOUR);
      await book(tokenA, start, new Date(start.getTime() + HOUR));

      const from = new Date(Date.now() - HOUR).toISOString();
      const to = new Date(Date.now() + 2 * HOUR).toISOString();
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/bookings?from=${from}&to=${to}`,
        headers: { authorization: `Bearer ${tokenA}` },
      });

      expect(JSON.parse(res.body).bookings).toHaveLength(0);
    });

    it('rejects an invalid date instead of crashing with a 500', async () => {
      // Easy to hit via the URL alone: '+' in the timezone decodes to a space,
      // so an unencoded '+00:00' corrupts the date. The driver used to refuse
      // to build the query and the endpoint ended in a 500.
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/bookings?from=2026-09-04T10:00:00 00:00',
        headers: { authorization: `Bearer ${tokenA}` },
      });

      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).error).toContain('from');
    });
  });

  describe('cancelling', () => {
    it("does not allow cancelling someone else's booking", async () => {
      const start = new Date(Date.now() + HOUR);
      const created = await book(tokenA, start, new Date(start.getTime() + HOUR));
      const id = JSON.parse(created.body).booking.id;

      const res = await app.inject({
        method: 'DELETE',
        url: `/api/v1/bookings/${id}`,
        headers: { authorization: `Bearer ${tokenB}` },
      });

      // Without this the access guarantee means nothing — anyone could free the slot.
      expect(res.statusCode).toBe(403);
    });
  });

  describe('acquiring a device', () => {
    it("blocks acquiring during someone else's booking window", async () => {
      await seedBooking(userIdB, new Date(Date.now() - HOUR), new Date(Date.now() + HOUR));

      const res = await acquire(tokenA);
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body).code).toBe('booked');
    });

    it('allows acquiring the device during your own booking window', async () => {
      await seedBooking(userIdA, new Date(Date.now() - HOUR), new Date(Date.now() + HOUR));

      expect((await acquire(tokenA)).statusCode).toBe(201);
    });

    it('does not block when the booking has not started yet', async () => {
      await seedBooking(userIdB, new Date(Date.now() + 2 * HOUR), new Date(Date.now() + 3 * HOUR));

      expect((await acquire(tokenA)).statusCode).toBe(201);
    });
  });

  describe('visibility in the device list', () => {
    const listDevices = (token: string) =>
      app.inject({
        method: 'GET',
        url: '/api/v1/devices',
        headers: { authorization: `Bearer ${token}` },
      });

    it('shows an ongoing booking on the device', async () => {
      // Without this the user only learned about someone else's booking after
      // being denied the device.
      await seedBooking(userIdB, new Date(Date.now() - HOUR), new Date(Date.now() + HOUR));

      const [device] = JSON.parse((await listDevices(tokenA)).body).devices;
      expect(device.bookedBy).not.toBeNull();
      expect(device.bookedBy.userEmail).toBe('b@example.com');
      expect(device.bookedBy.mine).toBe(false);
    });

    it("tells your own booking apart from someone else's", async () => {
      await seedBooking(userIdA, new Date(Date.now() - HOUR), new Date(Date.now() + HOUR));

      const [device] = JSON.parse((await listDevices(tokenA)).body).devices;
      expect(device.bookedBy.mine).toBe(true);
    });

    it('shows a booking even before the scheduler picks it up', async () => {
      // A booking from a few seconds ago stays 'scheduled' until the next
      // scheduler run yet already blocks acquisition — the list must go by the
      // time window, not the status, otherwise it lies for half a minute.
      await seedBooking(
        userIdB,
        new Date(Date.now() - 5_000),
        new Date(Date.now() + HOUR),
        'scheduled'
      );

      const [device] = JSON.parse((await listDevices(tokenA)).body).devices;
      expect(device.bookedBy).not.toBeNull();
    });

    it('does not show bookings outside the current window', async () => {
      await seedBooking(userIdB, new Date(Date.now() + 2 * HOUR), new Date(Date.now() + 3 * HOUR));

      const [device] = JSON.parse((await listDevices(tokenA)).body).devices;
      expect(device.bookedBy).toBeNull();
    });

    it('shows an upcoming booking when the device is free', async () => {
      // The scheduler reclaims the device when the window starts, so whoever
      // grabs it half an hour earlier gets kicked out mid-work.
      await seedBooking(
        userIdB,
        new Date(Date.now() + 30 * 60_000),
        new Date(Date.now() + 90 * 60_000)
      );

      const [device] = JSON.parse((await listDevices(tokenA)).body).devices;
      expect(device.bookedBy).toBeNull();
      expect(device.nextBooking).not.toBeNull();
      expect(device.nextBooking.mine).toBe(false);
    });

    it('picks the nearest of several upcoming bookings', async () => {
      const later = new Date(Date.now() + 2 * HOUR);
      const sooner = new Date(Date.now() + 30 * 60_000);
      await seedBooking(userIdB, later, new Date(later.getTime() + 30 * 60_000));
      await seedBooking(userIdA, sooner, new Date(sooner.getTime() + 30 * 60_000));

      const [device] = JSON.parse((await listDevices(tokenA)).body).devices;
      expect(new Date(device.nextBooking.startsAt).getTime()).toBeCloseTo(
        sooner.getTime(),
        -3
      );
      expect(device.nextBooking.mine).toBe(true);
    });

    it('skips bookings beyond the few-hour horizon', async () => {
      // A booking two days out is noise, not a warning — showing it would leave
      // nearly every device permanently annotated.
      await seedBooking(
        userIdB,
        new Date(Date.now() + 48 * HOUR),
        new Date(Date.now() + 49 * HOUR)
      );

      const [device] = JSON.parse((await listDevices(tokenA)).body).devices;
      expect(device.nextBooking).toBeNull();
    });

    it("warns when acquiring a device right before someone else's booking", async () => {
      await seedBooking(
        userIdB,
        new Date(Date.now() + 20 * 60_000),
        new Date(Date.now() + 80 * 60_000)
      );

      const res = await acquire(tokenA);
      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);
      expect(body.nextBooking).not.toBeNull();
      expect(body.nextBooking.by).toBe('b@example.com');
    });

    it('does not warn about your own upcoming booking', async () => {
      // Being kicked off a device by your own booking is no surprise.
      await seedBooking(
        userIdA,
        new Date(Date.now() + 20 * 60_000),
        new Date(Date.now() + 80 * 60_000)
      );

      const body = JSON.parse((await acquire(tokenA)).body);
      expect(body.nextBooking).toBeNull();
    });

    it('does not show a cancelled booking', async () => {
      await seedBooking(
        userIdB,
        new Date(Date.now() - HOUR),
        new Date(Date.now() + HOUR),
        'cancelled'
      );

      const [device] = JSON.parse((await listDevices(tokenA)).body).devices;
      expect(device.bookedBy).toBeNull();
    });
  });

  describe('recurring series', () => {
    const createSeriesReq = (
      token: string,
      body: Record<string, unknown>
    ) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/bookings/series',
        headers: { authorization: `Bearer ${token}` },
        payload: { serial: 'TEST123', ...body },
      });

    /** Tomorrow at the given hour — keeps the series always in the future. */
    const tomorrowAt = (hour: number) => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(hour, 0, 0, 0);
      return d;
    };

    it('creates an occurrence for each day of the series', async () => {
      const start = tomorrowAt(9);
      const res = await createSeriesReq(tokenA, {
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + 2 * 3_600_000).toISOString(),
        until: new Date(start.getTime() + 4 * 24 * 3_600_000).toISOString(),
        pattern: 'daily',
        note: 'regresja nocna',
      });

      expect(res.statusCode).toBe(201);
      expect(JSON.parse(res.body).created).toBe(5);

      const rows = await db.select().from(deviceBookings);
      expect(rows).toHaveLength(5);
      // All occurrences point at the same series.
      expect(new Set(rows.map((r) => r.seriesId)).size).toBe(1);
      expect(rows[0].seriesId).not.toBeNull();
    });

    it('materializes occurrences as regular bookings', async () => {
      // The crux of the chosen approach: from creation an occurrence is
      // indistinguishable from a one-off booking, so it blocks acquisition
      // with no extra logic.
      const start = new Date(Date.now() - 30 * 60_000);
      await createSeriesReq(tokenA, {
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + 2 * 3_600_000).toISOString(),
        until: new Date(start.getTime() + 2 * 24 * 3_600_000).toISOString(),
        pattern: 'daily',
      });

      const res = await acquire(tokenB);
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body).code).toBe('booked');
    });

    it('skips conflicting slots instead of rejecting the whole series', async () => {
      // One busy day shouldn't invalidate the other four.
      const start = tomorrowAt(9);
      const secondDay = new Date(start.getTime() + 24 * 3_600_000);
      await seedBooking(
        userIdB,
        secondDay,
        new Date(secondDay.getTime() + 3 * 3_600_000)
      );

      const res = await createSeriesReq(tokenA, {
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + 2 * 3_600_000).toISOString(),
        until: new Date(start.getTime() + 4 * 24 * 3_600_000).toISOString(),
        pattern: 'daily',
      });

      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);
      expect(body.created).toBe(4);
      expect(body.skipped).toHaveLength(1);
      expect(body.skipped[0].conflictsWithMine).toBe(false);
    });

    it('refuses when no slot of the series fits', async () => {
      // A series with not a single slot is a failure for the user, even though
      // the series row was created — we say so explicitly instead of returning 201.
      const start = tomorrowAt(9);
      await seedBooking(userIdB, start, new Date(start.getTime() + 2 * 3_600_000));

      const res = await createSeriesReq(tokenA, {
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + 2 * 3_600_000).toISOString(),
        until: start.toISOString(),
        pattern: 'daily',
      });

      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body).skipped).toHaveLength(1);
    });

    it('skips weekends with the weekdays pattern', async () => {
      // Start on the next Friday so the series has to skip the weekend.
      const friday = new Date();
      friday.setDate(friday.getDate() + ((5 - friday.getDay() + 7) % 7 || 7));
      friday.setHours(9, 0, 0, 0);

      const res = await createSeriesReq(tokenA, {
        startsAt: friday.toISOString(),
        endsAt: new Date(friday.getTime() + 3_600_000).toISOString(),
        until: new Date(friday.getTime() + 3 * 24 * 3_600_000).toISOString(),
        pattern: 'weekdays',
      });

      // Friday + Monday; Saturday and Sunday drop out.
      expect(JSON.parse(res.body).created).toBe(2);
    });

    it('rejects an unknown pattern', async () => {
      const start = tomorrowAt(9);
      const res = await createSeriesReq(tokenA, {
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + 3_600_000).toISOString(),
        until: new Date(start.getTime() + 24 * 3_600_000).toISOString(),
        pattern: 'co-drugi-czwartek',
      });
      expect(res.statusCode).toBe(400);
    });

    it('cancels future occurrences of a series, keeping past ones', async () => {
      const start = new Date(Date.now() - 26 * 3_600_000);
      const created = await createSeriesReq(tokenA, {
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + 2 * 3_600_000).toISOString(),
        until: new Date(start.getTime() + 3 * 24 * 3_600_000).toISOString(),
        pattern: 'daily',
      });
      const { seriesId } = JSON.parse(created.body);

      const res = await app.inject({
        method: 'DELETE',
        url: `/api/v1/bookings/series/${seriesId}`,
        headers: { authorization: `Bearer ${tokenA}` },
      });

      expect(res.statusCode).toBe(200);

      const rows = await db.select().from(deviceBookings);
      const past = rows.filter((r) => r.startsAt < new Date());
      const future = rows.filter((r) => r.startsAt > new Date());

      // Cancelling what already happened would falsify the history.
      expect(past.every((r) => r.status !== 'cancelled')).toBe(true);
      expect(future.every((r) => r.status === 'cancelled')).toBe(true);
    });

    it("does not allow cancelling someone else's series", async () => {
      const start = tomorrowAt(9);
      const created = await createSeriesReq(tokenA, {
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + 3_600_000).toISOString(),
        until: new Date(start.getTime() + 24 * 3_600_000).toISOString(),
        pattern: 'daily',
      });
      const { seriesId } = JSON.parse(created.body);

      const res = await app.inject({
        method: 'DELETE',
        url: `/api/v1/bookings/series/${seriesId}`,
        headers: { authorization: `Bearer ${tokenB}` },
      });
      expect(res.statusCode).toBe(403);
    });
  });

  describe('scheduler', () => {
    it('activates a booking when its time comes', async () => {
      const id = await seedBooking(
        userIdA,
        new Date(Date.now() - 60_000),
        new Date(Date.now() + HOUR)
      );

      const report = await runBookingScheduler();
      expect(report.activated).toContain(id);

      const [b] = await db
        .select()
        .from(deviceBookings)
        .where(eq(deviceBookings.id, id));
      expect(b.status).toBe('active');
    });

    it('takes the device away from an ad-hoc holder', async () => {
      // This is the whole difference between a booking and a calendar entry.
      await acquire(tokenA);
      const id = await seedBooking(
        userIdB,
        new Date(Date.now() - 60_000),
        new Date(Date.now() + HOUR)
      );

      const report = await runBookingScheduler();
      expect(report.preempted).toContain(id);

      const [session] = await db.select().from(deviceSessions);
      expect(session.status).toBe('preempted');
      expect(session.metadata?.preemptedByBooking).toBe(true);

      const [device] = await db
        .select()
        .from(devices)
        .where(eq(devices.id, deviceId));
      expect(device.status).toBe('online');
    });

    it('does not take the device away from the booking owner', async () => {
      await acquire(tokenA);
      await seedBooking(
        userIdA,
        new Date(Date.now() - 60_000),
        new Date(Date.now() + HOUR)
      );

      const report = await runBookingScheduler();
      expect(report.preempted).toHaveLength(0);

      const [session] = await db.select().from(deviceSessions);
      expect(session.status).toBe('active');
    });

    it('completes the booking and releases the device after the window ends', async () => {
      await acquire(tokenA);
      const id = await seedBooking(
        userIdA,
        new Date(Date.now() - 2 * HOUR),
        new Date(Date.now() - HOUR),
        'active'
      );

      const report = await runBookingScheduler();
      expect(report.completed).toContain(id);

      const [device] = await db
        .select()
        .from(devices)
        .where(eq(devices.id, deviceId));
      expect(device.status).toBe('online');
    });

    it('marks bookings that slept through their window as expired', async () => {
      // E.g. the server was down for the entire booking window.
      const id = await seedBooking(
        userIdA,
        new Date(Date.now() - 3 * HOUR),
        new Date(Date.now() - 2 * HOUR)
      );

      const report = await runBookingScheduler();
      expect(report.expired).toContain(id);
    });

    it('is idempotent - a second run changes nothing', async () => {
      await seedBooking(
        userIdA,
        new Date(Date.now() - 60_000),
        new Date(Date.now() + HOUR)
      );

      await runBookingScheduler();
      const second = await runBookingScheduler();

      expect(second.activated).toHaveLength(0);
      expect(second.preempted).toHaveLength(0);
      expect(second.completed).toHaveLength(0);
      expect(second.expired).toHaveLength(0);
    });
  });
});
