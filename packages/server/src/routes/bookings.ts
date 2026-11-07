import type { FastifyPluginAsync } from 'fastify';
import { and, eq, gte, lte, desc } from 'drizzle-orm';
import { authenticate, getClientIp } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { db } from '../db/client.js';
import { bookingSeries, deviceBookings, devices, users } from '../db/schema.js';
import {
  resolveViewer,
  findVisibleDevice,
} from '../services/device-access.js';
import { writeAuditLog } from '../services/audit.service.js';
import {
  findConflicts,
  createSeries,
  cancelSeries,
} from '../services/booking.service.js';
import { RECURRENCE_PATTERNS, MAX_OCCURRENCES } from '@mdf/shared';
import type { RecurrencePattern } from '@mdf/shared';
import { env } from '../config/env.js';

/**
 * Device bookings.
 *
 * A booking guarantees access within a time window: during it nobody else can
 * take the device, and if someone was holding it ad hoc, the schedule takes it
 * away from them.
 */
const bookingRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  // GET /api/v1/bookings?serial=&from=&to=&mine=true
  fastify.get('/', async (request, reply) => {
    const q = request.query as {
      serial?: string;
      from?: string;
      to?: string;
      mine?: string;
    };

    const filters = [];
    if (q.serial) {
      // Same filter as for devices: bookings of an invisible phone must not be
      // a shortcut to who's using it.
      const device = await findVisibleDevice(
        await resolveViewer(request.user!),
        q.serial
      );
      if (!device) return reply.send({ bookings: [] });
      filters.push(eq(deviceBookings.deviceId, device.id));
    }
    if (q.mine === 'true') {
      filters.push(eq(deviceBookings.userId, request.user!.sub));
    }
    // A bad date in a query param is the caller's error, not a server failure.
    // Without this check new Date('whatever') yielded Invalid Date, the driver
    // refused to build the query and the endpoint ended in a 500. Easy to hit
    // via URLs alone: '+' in the timezone decodes as a space, so an unencoded
    // '+00:00' breaks the date.
    for (const [name, value] of [
      ['from', q.from],
      ['to', q.to],
    ] as const) {
      if (value && Number.isNaN(new Date(value).getTime())) {
        return reply
          .status(400)
          .send({ error: `Nieprawidłowa data w parametrze ${name}`, code: 'invalid_date_param', params: { name } });
      }
    }

    if (q.from) filters.push(gte(deviceBookings.endsAt, new Date(q.from)));
    if (q.to) filters.push(lte(deviceBookings.startsAt, new Date(q.to)));

    const bookings = await db
      .select({
        id: deviceBookings.id,
        startsAt: deviceBookings.startsAt,
        endsAt: deviceBookings.endsAt,
        status: deviceBookings.status,
        note: deviceBookings.note,
        seriesId: deviceBookings.seriesId,
        createdAt: deviceBookings.createdAt,
        serial: devices.serial,
        model: devices.model,
        userId: deviceBookings.userId,
        userEmail: users.email,
        userName: users.name,
      })
      .from(deviceBookings)
      .innerJoin(devices, eq(devices.id, deviceBookings.deviceId))
      .innerJoin(users, eq(users.id, deviceBookings.userId))
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(desc(deviceBookings.startsAt));

    return reply.send({ bookings });
  });

  // POST /api/v1/bookings
  fastify.post(
    '/',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const { serial, startsAt, endsAt, note } = (request.body ?? {}) as {
        serial?: string;
        startsAt?: string;
        endsAt?: string;
        note?: string;
      };

      if (!serial || !startsAt || !endsAt) {
        return reply
          .status(400)
          .send({ error: 'serial, startsAt i endsAt są wymagane', code: 'booking_fields_required' });
      }

      const start = new Date(startsAt);
      const end = new Date(endsAt);

      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        return reply.status(400).send({ error: 'Nieprawidłowy format daty', code: 'invalid_date_format' });
      }
      if (end <= start) {
        return reply
          .status(400)
          .send({ error: 'Koniec rezerwacji musi być po jej początku', code: 'booking_end_before_start' });
      }

      // A small slip into the past is allowed, since the browser and server
      // clocks never run perfectly in sync.
      if (end.getTime() < Date.now() - 60_000) {
        return reply
          .status(400)
          .send({ error: 'Nie można rezerwować terminu w przeszłości', code: 'booking_in_past' });
      }

      const hours = (end.getTime() - start.getTime()) / 3_600_000;
      if (hours > env.BOOKING_MAX_HOURS) {
        return reply.status(400).send({
          error: `Rezerwacja nie może być dłuższa niż ${env.BOOKING_MAX_HOURS} h`,
          code: 'booking_too_long',
          params: { maxHours: env.BOOKING_MAX_HOURS },
        });
      }

      const device = await findVisibleDevice(
        await resolveViewer(request.user!),
        serial
      );

      if (!device) {
        return reply.status(404).send({ error: 'Urządzenie nie znalezione', code: 'device_not_found' });
      }

      const conflicts = await findConflicts(device.id, start, end);
      if (conflicts.length > 0) {
        return reply.status(409).send({
          error: 'Urządzenie jest już zarezerwowane w tym oknie',
          code: 'booking_conflict',
          conflicts: conflicts.map((c) => ({
            startsAt: c.startsAt,
            endsAt: c.endsAt,
            // Who booked it — without this the user doesn't know whom to sort it out with.
            mine: c.userId === request.user!.sub,
          })),
        });
      }

      const [booking] = await db
        .insert(deviceBookings)
        .values({
          deviceId: device.id,
          userId: request.user!.sub,
          startsAt: start,
          endsAt: end,
          note: note?.trim() || null,
        })
        .returning();

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'booking.create',
        resourceType: 'device',
        resourceId: serial,
        details: { startsAt: start.toISOString(), endsAt: end.toISOString() },
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      return reply.status(201).send({ booking });
    }
  );

  // POST /api/v1/bookings/series — recurring series
  fastify.post(
    '/series',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const { serial, startsAt, endsAt, until, pattern, note } = (request.body ??
        {}) as {
        serial?: string;
        startsAt?: string;
        endsAt?: string;
        until?: string;
        pattern?: string;
        note?: string;
      };

      if (!serial || !startsAt || !endsAt || !until || !pattern) {
        return reply.status(400).send({
          error: 'serial, startsAt, endsAt, until i pattern są wymagane',
          code: 'series_fields_required',
        });
      }

      if (!(RECURRENCE_PATTERNS as readonly string[]).includes(pattern)) {
        return reply.status(400).send({
          error: `Nieznany wzorzec powtarzania. Dozwolone: ${RECURRENCE_PATTERNS.join(', ')}`,
          code: 'unknown_recurrence_pattern',
          params: { allowed: RECURRENCE_PATTERNS.join(', ') },
        });
      }

      const start = new Date(startsAt);
      const end = new Date(endsAt);
      const untilDate = new Date(until);

      if ([start, end, untilDate].some((d) => Number.isNaN(d.getTime()))) {
        return reply.status(400).send({ error: 'Nieprawidłowy format daty', code: 'invalid_date_format' });
      }
      if (end <= start) {
        return reply
          .status(400)
          .send({ error: 'Koniec rezerwacji musi być po jej początku', code: 'booking_end_before_start' });
      }
      if (untilDate < start) {
        return reply
          .status(400)
          .send({ error: 'Koniec serii musi być po jej początku', code: 'series_end_before_start' });
      }

      const hours = (end.getTime() - start.getTime()) / 3_600_000;
      if (hours > env.BOOKING_MAX_HOURS) {
        return reply.status(400).send({
          error: `Rezerwacja nie może być dłuższa niż ${env.BOOKING_MAX_HOURS} h`,
          code: 'booking_too_long',
          params: { maxHours: env.BOOKING_MAX_HOURS },
        });
      }

      const device = await findVisibleDevice(
        await resolveViewer(request.user!),
        serial
      );

      if (!device) {
        return reply.status(404).send({ error: 'Urządzenie nie znalezione', code: 'device_not_found' });
      }

      const result = await createSeries({
        deviceId: device.id,
        userId: request.user!.sub,
        pattern: pattern as RecurrencePattern,
        startsAt: start,
        endsAt: end,
        until: untilDate,
        note: note?.trim() || null,
      });

      // A series from which not a single slot could be created is a failure for
      // the user — even though the series itself was created. We say so outright
      // instead of returning 201 with an empty list.
      if (result.created.length === 0) {
        return reply.status(409).send({
          error: 'Wszystkie terminy serii kolidują z istniejącymi rezerwacjami',
          code: 'series_all_conflict',
          skipped: result.skipped,
        });
      }

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'booking.series.create',
        resourceType: 'device',
        resourceId: serial,
        details: {
          pattern,
          created: result.created.length,
          skipped: result.skipped.length,
        },
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      return reply.status(201).send({
        seriesId: result.seriesId,
        created: result.created.length,
        skipped: result.skipped,
        maxOccurrences: MAX_OCCURRENCES,
      });
    }
  );

  // DELETE /api/v1/bookings/series/:id — cancel future occurrences of a series
  fastify.delete<{ Params: { id: string } }>(
    '/series/:id',
    async (request, reply) => {
      const [series] = await db
        .select()
        .from(bookingSeries)
        .where(eq(bookingSeries.id, request.params.id))
        .limit(1);

      if (!series) {
        return reply.status(404).send({ error: 'Seria nie znaleziona', code: 'series_not_found' });
      }

      const isOwner = series.userId === request.user!.sub;
      const isAdmin =
        request.user!.role === 'admin' || request.user!.role === 'super-admin';

      if (!isOwner && !isAdmin) {
        return reply
          .status(403)
          .send({ error: 'Możesz odwołać tylko własną serię', code: 'series_not_owner' });
      }

      const cancelled = await cancelSeries(series.id);

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'booking.series.cancel',
        resourceType: 'booking_series',
        resourceId: series.id,
        details: { cancelled, onBehalfOfOther: !isOwner },
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      return reply.send({ cancelled });
    }
  );

  // DELETE /api/v1/bookings/:id — cancellation
  fastify.delete<{ Params: { id: string } }>('/:id', async (request, reply) => {
    const [booking] = await db
      .select()
      .from(deviceBookings)
      .where(eq(deviceBookings.id, request.params.id))
      .limit(1);

    if (!booking) {
      return reply.status(404).send({ error: 'Rezerwacja nie znaleziona', code: 'booking_not_found' });
    }

    // Only an admin can cancel someone else's booking — otherwise the access
    // guarantee means nothing.
    const isOwner = booking.userId === request.user!.sub;
    const isAdmin =
      request.user!.role === 'admin' || request.user!.role === 'super-admin';

    if (!isOwner && !isAdmin) {
      return reply
        .status(403)
        .send({ error: 'Możesz odwołać tylko własną rezerwację', code: 'booking_not_owner' });
    }

    if (booking.status === 'completed' || booking.status === 'expired') {
      return reply
        .status(409)
        .send({ error: 'Ta rezerwacja już się zakończyła', code: 'booking_already_ended' });
    }

    await db
      .update(deviceBookings)
      .set({ status: 'cancelled' })
      .where(eq(deviceBookings.id, booking.id));

    await writeAuditLog({
      userId: request.user!.sub,
      userEmail: request.user!.email,
      action: 'booking.cancel',
      resourceType: 'booking',
      resourceId: booking.id,
      details: { onBehalfOfOther: !isOwner },
      ipAddress: getClientIp(request),
      userAgent: request.headers['user-agent'],
    });

    return reply.send({ message: 'Rezerwacja odwołana' });
  });
};

export default bookingRoutes;
