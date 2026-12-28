import { checkOpenUrl } from '../services/open-url.js';
import type { FastifyPluginAsync } from 'fastify';
import { eq, and, or, lte, gt, ne, desc, isNull, isNotNull } from 'drizzle-orm';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { writeAuditLog } from '../services/audit.service.js';
import { getClientIp } from '../middleware/auth.js';
import { db } from '../db/client.js';
import { devices, deviceSessions, users, adbKeys, deviceBookings, devicePools } from '../db/schema.js';
import { env } from '../config/env.js';
import { getSetting } from '../services/settings.service.js';
import {
  capturePackageBaseline,
  captureAccessibilityBaseline,
  restoreAccessibility,
  runDeviceCleanup,
} from '../services/cleanup.service.js';
import { findCurrentBooking } from '../services/booking.service.js';
import { teardownDevice, disconnectViewers } from '../services/session-teardown.service.js';
import {
  auditDeviceAction,
  truncateCommand,
} from '../services/device-audit.service.js';
import {
  resolveViewer,
  findVisibleDevice,
  listVisibilityCondition,
  isAdminRole,
} from '../services/device-access.js';
import { issueStreamTicket, issueDevtoolsTicket } from '../services/stream-ticket.service.js';
import { audioStreamUrlFor, videoStreamUrlFor } from '../messaging/device-subscriber.js';
import { touchSessionActivity, touchSessionActivityBySerial } from '../services/session-timeout.service.js';
import {
  startLogcatCapture,
  finishLogcatCapture,
  startActionCapture,
  finishActionCapture,
} from '../services/artifact.service.js';
import { deviceUrl } from '../provider-url.js';

/**
 * How far ahead to show upcoming bookings. Three hours covers planning for the
 * near part of the day; a longer horizon turns the warning into noise, since
 * almost every device has something scheduled "someday".
 */
const UPCOMING_BOOKING_HORIZON_MS = 3 * 60 * 60 * 1000;

/**
 * Device-mutating routes that WORK without a held session.
 *
 * By default every device mutation requires the caller to hold an active
 * session (see the guard below) — otherwise someone with permission who can
 * see the phone could send it input or commands while someone else is working
 * on it. Fail-closed: a route added six months from now is protected at once.
 * These are the exceptions that work without a session by nature:
 *  - acquire (`control` POST) creates the session itself,
 *  - release (`control` DELETE) has its own owner/admin logic,
 *  - management (rename, retire, restore) is `device:manage`,
 *  - APK install is a separate `device:install` (used from CI, without acquiring),
 *  - the stream ticket does its own session-ownership check.
 * The key is prefix-independent: we take the path fragment from `/devices`.
 */
const MUTATIONS_WITHOUT_SESSION = new Set([
  'POST /:serial/control',
  'DELETE /:serial/control',
  'PATCH /:serial',
  'DELETE /:serial',
  'POST /:serial/restore',
  'POST /:serial/install',
  'POST /:serial/stream-ticket',
]);

const deviceRoutes: FastifyPluginAsync = async (fastify) => {
  // All device routes require authentication
  fastify.addHook('preHandler', authenticate);

  /**
   * Device visibility — one guard for all `:serial` routes.
   *
   * Of the forty-odd device routes only five read the DB row at all; the rest
   * take the serial and call the provider. Checking in each one separately
   * would mean the next route added six months from now is an unnoticed hole.
   * This hook covers routes not yet written too.
   *
   * Missing access is reported as 404: distinguishing "doesn't exist" from
   * "exists, but not for you" would leak someone else's device inventory.
   */
  fastify.addHook('preHandler', async (request, reply) => {
    const serial = (request.params as { serial?: string })?.serial;
    if (!serial || !request.user) return;

    const viewer = await resolveViewer(request.user);
    const device = await findVisibleDevice(viewer, serial);
    if (!device) {
      return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
    }

    /**
     * Control requires holding the phone.
     *
     * The preview (scrcpy) is guarded by the stream ticket — only the session
     * owner gets one. But commands over HTTP routes (`input`, `shell`,
     * `keyevent`, files, etc.) used to check only permission and visibility, so
     * a permitted user could send input to a phone held by someone else without
     * acquiring it. This closes the gap: a device mutation requires the
     * caller's own active session. An admin acts as in a forced release — no session.
     */
    const routeSuffix = (request.routeOptions?.url ?? '').replace(/^.*\/devices/, '');
    const mutates =
      request.method === 'POST' ||
      request.method === 'PUT' ||
      request.method === 'PATCH' ||
      request.method === 'DELETE';
    if (
      mutates &&
      !MUTATIONS_WITHOUT_SESSION.has(`${request.method} ${routeSuffix}`) &&
      !isAdminRole(viewer.role)
    ) {
      const [session] = await db
        .select({ userId: deviceSessions.userId })
        .from(deviceSessions)
        .where(
          and(eq(deviceSessions.deviceId, device.id), eq(deviceSessions.status, 'active'))
        )
        .orderBy(desc(deviceSessions.startedAt))
        .limit(1);
      if (!session || session.userId !== request.user.sub) {
        return reply
          .status(403)
          .send({ error: 'Sterowanie urządzeniem wymaga przejęcia', code: 'session_required' });
      }
    }

    /**
     * Work activity extends the session.
     *
     * Only actions that change something on the device count. Reads are skipped
     * on purpose: the device screen polls state every 15 s, so a tab left open
     * overnight would hold the phone forever — which is exactly what the idle
     * timeout guards against.
     *
     * Release doesn't count either: the session is ending anyway, and extending
     * it at that same moment would muddle the usage record.
     */
    if (request.method === 'POST' || request.method === 'PUT' || request.method === 'PATCH') {
      // Don't block the response on the activity write — a few milliseconds
      // late changes nothing, but a stalled action does.
      void touchSessionActivity(device.id).catch(() => undefined);
    }
  });

  // GET /api/v1/devices — list devices
  fastify.get(
    '/',
    {
      preHandler: requirePermission('device:view'),
      schema: {
        summary: 'List devices',
        description:
          'A device can be acquired when it has `status: "online"`, ' +
          'empty `usedBy` (nobody is holding it) and either empty `bookedBy` or ' +
          '`bookedBy.mine: true`. `nextBooking` tells until when it is actually free.',
        querystring: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['online', 'busy', 'offline'] },
            platform: { type: 'string', enum: ['android', 'ios'] },
            /** `true` → retired only; retired are omitted by default. */
            retired: { type: 'string' },
          },
        },
      },
    },
    async (request, reply) => {
      const query = request.query as Record<string, string>;

      const viewer = await resolveViewer(request.user!);

      // Pool and team name travel with the device because an admin should see
      // everything labeled with whose it is — and recognizes unassigned ones
      // by the empty pool.
      let q = db
        .select({
          device: devices,
          poolName: devicePools.name,
          poolTeamId: devicePools.teamId,
        })
        .from(devices)
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .$dynamic();

      const conditions = [listVisibilityCondition(viewer)];
      if (query.status) conditions.push(eq(devices.status, query.status));
      if (query.platform) conditions.push(eq(devices.platform, query.platform));
      // Retired are shown ONLY on explicit request (the "Retired" tab);
      // the normal list doesn't carry them.
      conditions.push(
        query.retired === 'true'
          ? isNotNull(devices.retiredAt)
          : isNull(devices.retiredAt)
      );

      const active = conditions.filter(Boolean);
      if (active.length > 0) q = q.where(and(...(active as NonNullable<typeof active[number]>[])));

      // Without ORDER BY, PostgreSQL returns rows in physical order, which
      // changes on every UPDATE — the heartbeat rewrites the row every 5 s per
      // device, so a list refreshed every 3 s could order devices differently
      // each time. We sort by model, with serial breaking ties between two
      // units of the same phone.
      const result = await q.orderBy(devices.model, devices.serial).limit(500);

      // Get active sessions with user info
      const activeSessions = await db
        .select({
          deviceId: deviceSessions.deviceId,
          userName: users.name,
          userEmail: users.email,
          startedAt: deviceSessions.startedAt,
        })
        .from(deviceSessions)
        .innerJoin(users, eq(deviceSessions.userId, users.id))
        .where(eq(deviceSessions.status, 'active'));

      const sessionMap = new Map(
        activeSessions.map((s) => [s.deviceId, s])
      );

      // Bookings in effect right now. The condition is the same as in
      // findCurrentBooking (which blocks acquiring a device): the time window
      // matters, not the status. A booking from ten seconds ago still has
      // status 'scheduled' until the scheduler picks it up — but already blocks.
      const now = new Date();
      const currentBookings = await db
        .select({
          deviceId: deviceBookings.deviceId,
          userId: deviceBookings.userId,
          userName: users.name,
          userEmail: users.email,
          startsAt: deviceBookings.startsAt,
          endsAt: deviceBookings.endsAt,
          note: deviceBookings.note,
        })
        .from(deviceBookings)
        .innerJoin(users, eq(deviceBookings.userId, users.id))
        .where(
          and(
            or(
              eq(deviceBookings.status, 'scheduled'),
              eq(deviceBookings.status, 'active')
            ),
            lte(deviceBookings.startsAt, now),
            gt(deviceBookings.endsAt, now)
          )
        );

      const bookingMap = new Map(currentBookings.map((b) => [b.deviceId, b]));

      // The nearest upcoming booking. It matters because the scheduler takes
      // the device at the window's start — whoever grabs a phone half an hour
      // before someone else's booking gets kicked off mid-work.
      // Bounded window: a booking three days out is noise, not a warning.
      const horizon = new Date(now.getTime() + UPCOMING_BOOKING_HORIZON_MS);
      const upcoming = await db
        .select({
          deviceId: deviceBookings.deviceId,
          userId: deviceBookings.userId,
          userName: users.name,
          userEmail: users.email,
          startsAt: deviceBookings.startsAt,
          endsAt: deviceBookings.endsAt,
          note: deviceBookings.note,
        })
        .from(deviceBookings)
        .innerJoin(users, eq(deviceBookings.userId, users.id))
        .where(
          and(
            eq(deviceBookings.status, 'scheduled'),
            gt(deviceBookings.startsAt, now),
            lte(deviceBookings.startsAt, horizon)
          )
        )
        .orderBy(deviceBookings.startsAt);

      // The query is sorted ascending, so the first booking for a device is
      // the nearest one.
      const nextBookingMap = new Map<string, (typeof upcoming)[number]>();
      for (const b of upcoming) {
        if (!nextBookingMap.has(b.deviceId)) nextBookingMap.set(b.deviceId, b);
      }

      const devicesWithSessions = result.map((row) => {
        const d = row.device;
        const booking = bookingMap.get(d.id);
        const next = nextBookingMap.get(d.id);
        return {
          ...d,
          // Label for the admin: whose device this is, or if nobody's, that
          // it's awaiting assignment. For everyone else it's always assigned
          // anyway, or they wouldn't see it.
          poolName: row.poolName ?? null,
          unassigned: d.poolId === null,
          usedBy: sessionMap.get(d.id) ?? null,
          bookedBy: booking
            ? {
                userName: booking.userName,
                userEmail: booking.userEmail,
                startsAt: booking.startsAt,
                endsAt: booking.endsAt,
                note: booking.note,
                // Your own booking doesn't block — the UI distinguishes them
                // so it doesn't warn a user off their own device.
                mine: booking.userId === request.user!.sub,
              }
            : null,
          nextBooking: next
            ? {
                userName: next.userName,
                userEmail: next.userEmail,
                startsAt: next.startsAt,
                endsAt: next.endsAt,
                note: next.note,
                mine: next.userId === request.user!.sub,
              }
            : null,
        };
      });

      return reply.send({ devices: devicesWithSessions, total: result.length });
    }
  );

  // GET /api/v1/devices/:serial — device details
  fastify.get<{ Params: { serial: string } }>(
    '/:serial',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      const [device] = await db
        .select()
        .from(devices)
        .where(eq(devices.serial, request.params.serial))
        .limit(1);

      if (!device) {
        return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
      }

      // Get active session if any
      const [activeSession] = await db
        .select()
        .from(deviceSessions)
        .where(
          and(
            eq(deviceSessions.deviceId, device.id),
            eq(deviceSessions.status, 'active')
          )
        )
        .limit(1);

      return reply.send({
        device,
        activeSession: activeSession ?? null,
        // The client uses this to compute how long until the idle timeout
        // (lastActivityAt + limit), to warn before the phone is taken away.
        sessionTimeoutMins: env.SESSION_TIMEOUT_MINS,
      });
    }
  );

  // POST /api/v1/devices/:serial/keepalive — extend the session ("I'm staying")
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/keepalive',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      // The global preHandler bumps activity on every POST; we do it here
      // explicitly too, so the "I'm staying" intent doesn't rely on a side effect.
      await touchSessionActivityBySerial(request.params.serial);
      return reply.send({ ok: true });
    }
  );

  // PATCH /api/v1/devices/:serial — update device (tags, custom name) — admin only
  fastify.patch<{ Params: { serial: string } }>(
    '/:serial',
    { preHandler: requirePermission('device:manage') },
    async (request, reply) => {
      const body = request.body as { tags?: string[]; customName?: string };
      const [device] = await db
        .select()
        .from(devices)
        .where(eq(devices.serial, request.params.serial))
        .limit(1);

      if (!device) {
        return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
      }

      const updates: Record<string, any> = { updatedAt: new Date() };

      if (body.tags !== undefined) {
        updates.tags = body.tags;
      }

      if (body.customName !== undefined) {
        const meta = (device.metadata as Record<string, unknown>) ?? {};
        updates.metadata = { ...meta, customName: body.customName || undefined };
      }

      const [updated] = await db
        .update(devices)
        .set(updates)
        .where(eq(devices.id, device.id))
        .returning();

      return reply.send({ device: updated });
    }
  );

  /**
   * DELETE /api/v1/devices/:serial — retire a permanently detached phone.
   *
   * Soft (the `retiredAt` marker), not by deleting the row — history stays.
   * Offline only: a working or connected phone can't be hidden by mistake. If
   * it returns to the bus, the subscriber un-retires it on its own.
   */
  fastify.delete<{ Params: { serial: string } }>(
    '/:serial',
    { preHandler: requirePermission('device:manage') },
    async (request, reply) => {
      const [device] = await db
        .select()
        .from(devices)
        .where(eq(devices.serial, request.params.serial))
        .limit(1);
      if (!device) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
      if (device.status !== 'offline') {
        return reply.status(409).send({
          error: 'Można wycofać tylko urządzenie offline',
          code: 'device_not_offline',
        });
      }

      const [updated] = await db
        .update(devices)
        .set({ retiredAt: new Date(), updatedAt: new Date() })
        .where(eq(devices.id, device.id))
        .returning();

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'device.retire',
        resourceType: 'device',
        resourceId: device.serial,
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      return reply.send({ device: updated });
    }
  );

  // POST /api/v1/devices/:serial/restore — restore a retired device
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/restore',
    { preHandler: requirePermission('device:manage') },
    async (request, reply) => {
      const [device] = await db
        .select()
        .from(devices)
        .where(eq(devices.serial, request.params.serial))
        .limit(1);
      if (!device) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });

      const [updated] = await db
        .update(devices)
        .set({ retiredAt: null, updatedAt: new Date() })
        .where(eq(devices.id, device.id))
        .returning();

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'device.restore',
        resourceType: 'device',
        resourceId: device.serial,
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      return reply.send({ device: updated });
    }
  );

  // POST /api/v1/devices/:serial/control — acquire device
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/control',
    {
      preHandler: requirePermission('device:control'),
      schema: {
        summary: 'Acquire device',
        description:
          'Starts a session. The response carries `nextBooking` if another ' +
          'reservation will take the device within the next few hours — ' +
          'worth checking before starting a long test.\n\n' +
          'Rejections: `409 code:"booked"` (another reservation), ' +
          '`409` (in use by someone else), `409` (device offline).',
        params: {
          type: 'object',
          required: ['serial'],
          properties: { serial: { type: 'string' } },
        },
      },
    },
    async (request, reply) => {
      const [device] = await db
        .select()
        .from(devices)
        .where(eq(devices.serial, request.params.serial))
        .limit(1);

      if (!device) {
        return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
      }

      if (device.status === 'offline') {
        return reply.status(409).send({ error: 'Device is offline', code: 'device_offline' });
      }

      // A booking takes precedence over ad-hoc acquisition — that's its
      // guarantee. Your own booking doesn't get in the way; someone else's blocks.
      const currentBooking = await findCurrentBooking(device.id);
      if (currentBooking && currentBooking.userId !== request.user!.sub) {
        const [holder] = await db
          .select({ email: users.email, name: users.name })
          .from(users)
          .where(eq(users.id, currentBooking.userId))
          .limit(1);

        return reply.status(409).send({
          error: 'Urzadzenie jest zarezerwowane',
          code: 'booked',
          booking: {
            startsAt: currentBooking.startsAt,
            endsAt: currentBooking.endsAt,
            by: holder?.name ?? holder?.email ?? null,
          },
        });
      }

      // Check if already in use
      //
      // Sorting isn't decoration: without it the DB returns an arbitrary row,
      // and with two active sessions on the same device chance decides. We take
      // the newest — that's the one matching current work.
      const [existingSession] = await db
        .select()
        .from(deviceSessions)
        .where(
          and(
            eq(deviceSessions.deviceId, device.id),
            eq(deviceSessions.status, 'active')
          )
        )
        .orderBy(desc(deviceSessions.startedAt))
        .limit(1);

      if (existingSession) {
        if (existingSession.userId === request.user!.sub) {
          // Same user — close old session and create new one.
          // We close all stale ones, not just one: a leftover active session
          // makes the next release hit it instead of the current one, along
          // with its stale device-state snapshot.
          const now = new Date();
          await db
            .update(deviceSessions)
            .set({
              status: 'ended',
              endedAt: now,
              durationSecs: Math.floor((now.getTime() - existingSession.startedAt.getTime()) / 1000),
            })
            .where(
              and(
                eq(deviceSessions.deviceId, device.id),
                eq(deviceSessions.status, 'active')
              )
            );
        } else {
          return reply.status(409).send({
            error: 'Device is already in use',
            code: 'device_in_use',
            userId: existingSession.userId,
          });
        }
      }

      // Snapshot of the user's packages. Stored in the session as a reference
      // point for cleanup — on release we remove only what was added during
      // this session.
      const packageBaseline = await capturePackageBaseline(device.serial);
      // Accessibility settings persist on the phone after a session — screen
      // reader, font scale, density. Captured here, they're restored on release.
      const a11yBaseline = await captureAccessibilityBaseline(device.serial);

      // Create session
      //
      // A DB index enforces one active session per device. With two concurrent
      // requests — which is how React in strict mode works, mounting the screen
      // twice — the second one hits a uniqueness error here. That's not a
      // failure: it means the session was just created, so we return the
      // existing one instead of an error to the user.
      const [session] = await db
        .insert(deviceSessions)
        .values({
          deviceId: device.id,
          userId: request.user!.sub,
          status: 'active',
          usageType: 'manual',
          startedAt: new Date(),
          metadata: {
            ...(packageBaseline ? { packageBaseline } : {}),
            ...(a11yBaseline ? { a11yBaseline } : {}),
          },
        })
        .onConflictDoNothing()
        .returning();

      if (!session) {
        const [existing] = await db
          .select()
          .from(deviceSessions)
          .where(
            and(
              eq(deviceSessions.deviceId, device.id),
              eq(deviceSessions.status, 'active')
            )
          )
          .orderBy(desc(deviceSessions.startedAt))
          .limit(1);

        if (existing && existing.userId === request.user!.sub) {
          return reply.status(201).send({
            session: existing,
            streamUrl: device.streamUrl,
            nextBooking: null,
          });
        }
        return reply.status(409).send({ error: 'Device is already in use', code: 'device_in_use' });
      }

      // Logcat capture starts with the session. Logcat has no history — turned
      // on only after a bug is noticed, it would miss what led up to it.
      await startLogcatCapture(device.serial, session.id);
      // Action log the same way — disabled by default in settings.
      await startActionCapture(device.serial, session.id);

      // Update device status
      await db
        .update(devices)
        .set({ status: 'busy', updatedAt: new Date() })
        .where(eq(devices.id, device.id));

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'device.control.acquire',
        resourceType: 'device',
        resourceId: device.serial,
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      // Acquisition succeeded, but if someone else's booking starts soon the
      // scheduler will take the device mid-work. Better to say so right away
      // than let someone start a long test on borrowed time.
      const [upcoming] = await db
        .select({
          startsAt: deviceBookings.startsAt,
          userName: users.name,
        })
        .from(deviceBookings)
        .innerJoin(users, eq(deviceBookings.userId, users.id))
        .where(
          and(
            eq(deviceBookings.deviceId, device.id),
            eq(deviceBookings.status, 'scheduled'),
            gt(deviceBookings.startsAt, new Date()),
            ne(deviceBookings.userId, request.user!.sub)
          )
        )
        .orderBy(deviceBookings.startsAt)
        .limit(1);

      return reply.status(201).send({
        session,
        streamUrl: device.streamUrl,
        nextBooking: upcoming
          ? { startsAt: upcoming.startsAt, by: upcoming.userName }
          : null,
      });
    }
  );

  // DELETE /api/v1/devices/:serial/control — release device
  fastify.delete<{ Params: { serial: string } }>(
    '/:serial/control',
    {
      preHandler: requirePermission('device:control'),
      schema: {
        summary: 'Release device',
        description:
          'Ends the session and cleans up the device: uninstalls apps ' +
          'installed during it, clears the clipboard, returns to the home ' +
          'screen. Call this ALSO when tests fail — a device not released ' +
          'blocks others until the idle timeout kicks in.',
        params: {
          type: 'object',
          required: ['serial'],
          properties: { serial: { type: 'string' } },
        },
      },
    },
    async (request, reply) => {
      const [device] = await db
        .select()
        .from(devices)
        .where(eq(devices.serial, request.params.serial))
        .limit(1);

      if (!device) {
        return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
      }

      // Find active session for this user — the newest, because without sorting
      // the DB returns an arbitrary one and you could close the wrong session.
      const [own] = await db
        .select()
        .from(deviceSessions)
        .where(
          and(
            eq(deviceSessions.deviceId, device.id),
            eq(deviceSessions.userId, request.user!.sub),
            eq(deviceSessions.status, 'active')
          )
        )
        .orderBy(desc(deviceSessions.startedAt))
        .limit(1);

      /**
       * An admin also releases someone else's session.
       *
       * Without this a phone could get stuck for good: just move it to another
       * pool while someone was working on it. The working user lost visibility,
       * so their release returned 404, while the admin's release found NONE of
       * their own sessions and answered "already released", doing nothing. The
       * device sat as busy until the idle timeout, with no way to reclaim it.
       *
       * Interrupting someone else's work is recorded in the audit log — an
       * action that must be discoverable.
       */
      let session = own;
      let forciblyTaken = false;

      if (!session && isAdminRole(request.user!.role)) {
        const [foreign] = await db
          .select()
          .from(deviceSessions)
          .where(
            and(
              eq(deviceSessions.deviceId, device.id),
              eq(deviceSessions.status, 'active')
            )
          )
          .orderBy(desc(deviceSessions.startedAt))
          .limit(1);

        if (foreign) {
          session = foreign;
          forciblyTaken = true;
        }
      }

      if (!session) {
        // The device is no longer held by this person anyway, so the goal is
        // met. An error here used to scare the user on a second click, or on a
        // release already closed earlier by leaving the screen.
        return reply.send({
          message: 'Device released',
          alreadyReleased: true,
        });
      }

      // Admin release uses the same iOS policy as leaving the screen; the
      // Android endpoints don't handle the iPhone.
      if (device.platform === 'ios') {
        const sessionId = session.id;
        const result = await db.transaction(async tx => {
          await tx.select({ id: devices.id }).from(devices).where(eq(devices.id, device.id)).for('no key update');
          const [current] = await tx.select().from(deviceSessions).where(and(
            eq(deviceSessions.id, sessionId), eq(deviceSessions.status, 'active'),
          )).limit(1);
          if (!current) return null;
          const report = await teardownDevice({ serial: device.serial, sessionId: current.id,
            deviceId: device.id, providerId: device.providerId, metadata: current.metadata, platform: 'ios',
          });
          const now = new Date();
          await tx.update(deviceSessions).set({ status: 'ended', endedAt: now,
            durationSecs: Math.floor((now.getTime() - current.startedAt.getTime()) / 1000),
            metadata: { ...current.metadata, ...(report.cleanup ? { cleanup: report.cleanup } : {}),
              ...(report.restoredAccessibility ? { restoredAccessibility: report.restoredAccessibility } : {}) },
          }).where(eq(deviceSessions.id, current.id));
          return report;
        });
        await writeAuditLog({ userId: request.user!.sub, action: 'device.control.release',
          resourceType: 'device', resourceId: device.serial,
          details: { sessionId, forced: forciblyTaken, cleanup: result?.cleanup ?? null,
            restoredAccessibility: result?.restoredAccessibility ?? null },
        });
        return reply.send({ message: 'Device released', cleanup: result?.cleanup ?? null });
      }

      // Cut off control first: an open preview window (e.g. a separate window)
      // held a WebSocket to the provider and after release could keep clicking
      // on the phone. The ticket only guards opening the connection, not one
      // already open.
      await disconnectViewers(device.serial);

      // Disable remote debug if active
      try {
        await fetch(
          `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/remote-debug/disable`,
          { method: 'POST', signal: AbortSignal.timeout(5000) }
        );
      } catch {}

      // Cleanup before returning the device to the pool. Done here because the
      // device is still formally busy — nobody will acquire it during the uninstall.
      // We close the log BEFORE cleanup: uninstalling apps generates its own
      // entries, which there's no reason to append to the tester's work log.
      await finishLogcatCapture(
        device.serial,
        session.id,
        device.id,
        device.providerId
      );
      // We close the action log in the same place for the same reason: before
      // cleanup, so uninstalling apps isn't appended as tester actions.
      await finishActionCapture(
        device.serial,
        session.id,
        device.id,
        device.providerId
      );

      const baseline =
        (session.metadata?.packageBaseline as string[] | undefined) ?? null;
      const cleanupReport = await runDeviceCleanup(device.serial, baseline);

      // After app cleanup: a phone that talks with an enlarged font is a puzzle
      // for the next person, not a setting they asked for.
      const restoredA11y = await restoreAccessibility(
        device.serial,
        (session.metadata?.a11yBaseline as never) ?? null
      );

      const now = new Date();
      const durationSecs = Math.floor(
        (now.getTime() - session.startedAt.getTime()) / 1000
      );

      // End session
      await db
        .update(deviceSessions)
        .set({
          status: 'ended',
          endedAt: now,
          durationSecs,
          metadata: {
            ...(session.metadata ?? {}),
            ...(cleanupReport ? { cleanup: cleanupReport } : {}),
          },
        })
        .where(eq(deviceSessions.id, session.id));

      // We also close stale sessions of the same user on this device — the
      // device returns to the pool, so none of them describes the actual state
      // anymore.
      await db
        .update(deviceSessions)
        .set({ status: 'ended', endedAt: now })
        .where(
          and(
            eq(deviceSessions.deviceId, device.id),
            eq(deviceSessions.userId, request.user!.sub),
            eq(deviceSessions.status, 'active')
          )
        );

      // Update device status back to online
      await db
        .update(devices)
        .set({ status: 'online', updatedAt: now })
        .where(eq(devices.id, device.id));

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'device.control.release',
        resourceType: 'device',
        resourceId: device.serial,
        details: {
          durationSecs,
          cleanup: cleanupReport
            ? {
                uninstalled: cleanupReport.uninstalled,
                failed: cleanupReport.failed?.length ?? 0,
              }
            : 'skipped',
          ...(restoredA11y && restoredA11y.length > 0
            ? { restoredAccessibility: restoredA11y }
            : {}),
          // Interrupting someone else's work must show in the log — otherwise
          // the person whose phone vanished from under them can't check why.
          ...(forciblyTaken ? { forcedRelease: true, sessionOwnerId: session.userId } : {}),
        },
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      return reply.send({
        message: 'Device released',
        ...(forciblyTaken ? { forcedRelease: true } : {}),
        durationSecs,
        cleanup: cleanupReport,
        ...(restoredA11y && restoredA11y.length > 0
          ? { restoredAccessibility: restoredA11y }
          : {}),
      });
    }
  );
  // --- Device operation endpoints (proxy to provider) ---

  // POST /api/v1/devices/:serial/shell
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/shell',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const { command } = request.body as { command?: string };
      if (command) {
        // The command text can be sensitive (someone types a password into a
        // command), so the log is visible only to admins. We await the write:
        // a log that drops entries under load answers questions with "probably
        // nobody did that". The cost is one DB write for operations that number
        // a few per session.
        await auditDeviceAction(request, request.params.serial, 'device.shell', {
          command: truncateCommand(command),
        });
      }
      if (!command) {
        return reply.status(400).send({ error: 'command is required', code: 'command_required' });
      }

      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/shell`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command }),
        }
      );

      if (!res.ok) {
        return reply.status(res.status).send(await res.json());
      }

      return reply.send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/logcat?lines=100
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/logcat',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      const query = request.query as { lines?: string };
      const lines = query.lines ?? '100';

      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/logcat?lines=${lines}`
      );

      if (!res.ok) {
        return reply.status(res.status).send(await res.json());
      }

      return reply.send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/screenshot
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/screenshot',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/screenshot`
      );

      if (!res.ok) {
        return reply.status(res.status).send({ error: 'Screenshot failed', code: 'screenshot_failed' });
      }

      const buffer = Buffer.from(await res.arrayBuffer());
      await auditDeviceAction(request, request.params.serial, 'device.screenshot');
      return reply.header('Content-Type', 'image/png').send(buffer);
    }
  );

  // POST /api/v1/devices/:serial/install (proxy multipart to provider)
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/install',
    { preHandler: requirePermission('device:install') },
    async (request, reply) => {
      // Forward the raw body to provider
      const contentType = request.headers['content-type'];
      if (!contentType?.includes('multipart')) {
        return reply.status(400).send({ error: 'Multipart file upload required', code: 'multipart_required' });
      }

      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/install`,
        {
          method: 'POST',
          headers: { 'Content-Type': contentType },
          body: request.raw,
          duplex: 'half',
        }
      );

      if (!res.ok) {
        return reply.status(res.status).send(await res.json());
      }

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'device.install',
        resourceType: 'device',
        resourceId: request.params.serial,
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      return reply.send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/input — type text
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/input',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/input`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request.body),
        }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/keyevent — send keycode
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/keyevent',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/keyevent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request.body),
        }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/camera — open the camera (intent, not a key)
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/camera',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/camera`,
        { method: 'POST' }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/open-url — open URL in browser
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/open-url',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const checked = checkOpenUrl((request.body as { url?: unknown } | undefined)?.url);
      if (!checked.ok) return reply.status(400).send(checked.body);
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/open-url`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: checked.url }),
        }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/sms — recent SMS messages (reading OTPs in remote testing).
  // device:control (like the clipboard — sensitive content) + settings gate + audit.
  fastify.get<{ Params: { serial: string }; Querystring: { limit?: string } }>(
    '/:serial/sms',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      if (!(await getSetting('sms.reader.enabled'))) {
        return reply.status(403).send({ error: 'Czytnik SMS jest wyłączony', code: 'feature_disabled' });
      }
      const qs = request.query.limit ? `?limit=${encodeURIComponent(request.query.limit)}` : '';
      const res = await fetch(`${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/sms${qs}`);
      await auditDeviceAction(request, request.params.serial, 'device.sms.read');
      return reply.status(res.status).send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/clipboard — get clipboard
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/clipboard',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/clipboard`
      );
      // The fact of the read, without content: the clipboard can carry a
      // password, and the log shouldn't be a second place it sits.
      await auditDeviceAction(request, request.params.serial, 'device.clipboard.read');
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/clipboard — set clipboard
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/clipboard',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/clipboard`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request.body),
        }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/apps — list installed apps
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/apps',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      const res = await fetch(`${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/apps`);
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/launch — launch app
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/launch',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/launch`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/uninstall — uninstall app
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/uninstall',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/uninstall`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      // Uninstalling changes the phone's state for the next person — the
      // package name is the only information that matters here.
      await auditDeviceAction(request, request.params.serial, 'device.app.uninstall', {
        packageName: (request.body as { packageName?: string })?.packageName,
      });
      return reply.status(res.status).send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/accessibility
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/accessibility',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(`${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/accessibility`);
      return reply.status(res.status).send(await res.json());
    }
  );

  /**
   * GET /api/v1/devices/:serial/presentation
   *
   * Screen shape and color transforms applied by the display — i.e. what the
   * captured image doesn't contain. Same permission as the preview, since it
   * serves only that.
   */
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/presentation',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(`${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/presentation`);
      return reply.status(res.status).send(await res.json());
    }
  );

  /**
   * GET /api/v1/devices/:serial/a11y-audit
   *
   * Same permission as the preview: the audit reads the device's current
   * screen, so whoever can't look at it can't x-ray it either.
   */
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/a11y-audit',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/a11y-audit`
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  /**
   * POST /api/v1/devices/:serial/a11y-audit/scale
   *
   * Briefly changes the phone's settings, so it requires control, not just the
   * preview — even though the result is a report, not a change.
   */
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/a11y-audit/scale',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/a11y-audit/scale`,
        { method: 'POST' }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/accessibility
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/accessibility',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/accessibility`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/accessibility/dump
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/accessibility/dump',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(`${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/accessibility/dump`);
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/record/start
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/record/start',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      // The recording length is decided by a farm setting, not the browser —
      // otherwise the limit would be just a suggestion to anyone sending their
      // own request.
      const maxMinutes = (await getSetting('recording.maxMinutes')) as number;
      const body = { ...(request.body as object), maxDuration: maxMinutes * 60 };

      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/record/start`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/record/stop — returns MP4 file
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/record/stop',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/record/stop`,
        { method: 'POST' }
      );
      if (!res.ok) {
        return reply.status(res.status).send(await res.json());
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      await auditDeviceAction(request, request.params.serial, 'device.record.download', {
        sizeBytes: buffer.length,
      });

      return reply
        .header('Content-Type', 'video/mp4')
        .header('Content-Disposition', `attachment; filename="recording-${request.params.serial}.mp4"`)
        .send(buffer);
    }
  );

  // POST /api/v1/devices/:serial/rotate
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/rotate',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/rotate`,
        { method: 'POST' }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/screen-power
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/screen-power',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/screen-power`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/panels
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/panels',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/panels`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/scrcpy-clipboard
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/scrcpy-clipboard',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/scrcpy-clipboard`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/scrcpy-text
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/scrcpy-text',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/scrcpy-text`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/info — device info
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/info',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      const res = await fetch(`${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/info`);
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/wifi
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/wifi',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/wifi`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/bluetooth
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/bluetooth',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/bluetooth`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/files
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/files',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      const query = request.query as { path?: string };
      const qs = query.path ? `?path=${encodeURIComponent(query.path)}` : '';
      const res = await fetch(`${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/files${qs}`);
      return reply.status(res.status).send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/files/pull
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/files/pull',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const query = request.query as { path?: string };
      if (!query.path) return reply.status(400).send({ error: 'path is required', code: 'path_required' });
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/files/pull?path=${encodeURIComponent(query.path)}`
      );
      if (!res.ok) return reply.status(res.status).send(await res.json());
      const buffer = Buffer.from(await res.arrayBuffer());
      const disposition = res.headers.get('Content-Disposition') || 'attachment';
      // Exfiltrating data from the device — with the file name, because without
      // it the entry only says "something was pulled".
      await auditDeviceAction(request, request.params.serial, 'device.file.pull', {
        path: query.path,
      });
      return reply.header('Content-Disposition', disposition).send(buffer);
    }
  );

  // POST /api/v1/devices/:serial/files/push
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/files/push',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const query = request.query as { path?: string };
      if (!query.path) return reply.status(400).send({ error: 'path is required', code: 'path_required' });
      const contentType = request.headers['content-type'];
      if (!contentType?.includes('multipart')) return reply.status(400).send({ error: 'Multipart required', code: 'multipart_required' });
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/files/push?path=${encodeURIComponent(query.path)}`,
        { method: 'POST', headers: { 'Content-Type': contentType }, body: request.raw, duplex: 'half' }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // DELETE /api/v1/devices/:serial/files
  fastify.delete<{ Params: { serial: string } }>(
    '/:serial/files',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/files`,
        { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/forward — list forwards
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/forward',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(`${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/forward`);
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/forward — create forward
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/forward',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/forward`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // DELETE /api/v1/devices/:serial/forward — remove forward
  fastify.delete<{ Params: { serial: string } }>(
    '/:serial/forward',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/forward`,
        { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/reverse — list reverses
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/reverse',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(`${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/reverse`);
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/reverse — create reverse
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/reverse',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/reverse`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // DELETE /api/v1/devices/:serial/reverse — remove reverse
  fastify.delete<{ Params: { serial: string } }>(
    '/:serial/reverse',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/reverse`,
        { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/stream-ticket — one-time ticket for the preview
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/stream-ticket',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      const [device] = await db
        .select()
        .from(devices)
        .where(eq(devices.serial, request.params.serial))
        .limit(1);

      if (!device) {
        return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
      }

      // Only whoever holds the device gets a ticket. The screen preview shows
      // everything visible on the phone — including login credentials typed by
      // the person using it.
      const [session] = await db
        .select({ userId: deviceSessions.userId })
        .from(deviceSessions)
        .where(
          and(
            eq(deviceSessions.deviceId, device.id),
            eq(deviceSessions.status, 'active')
          )
        )
        .limit(1);

      if (!session || session.userId !== request.user!.sub) {
        return reply.status(403).send({
          error: 'Podgląd ekranu wymaga przejęcia urządzenia',
          code: 'session_required',
        });
      }

      const ticket = await issueStreamTicket(device.serial);
      // audioStreamUrl / videoStreamUrl: the same ticket also authorizes the iOS audio
      // and fast-preview WS (null for Android / when the provider has none).
      return reply.send({
        ticket,
        streamUrl: device.streamUrl,
        audioStreamUrl: audioStreamUrlFor(device.serial),
        videoStreamUrl: videoStreamUrlFor(device.serial),
      });
    }
  );

  // POST /api/v1/devices/:serial/remote-debug/enable
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/remote-debug/enable',
    {
      preHandler: requirePermission('device:control'),
      schema: {
        summary: 'Enable remote ADB',
        description:
          'Exposes the device over TCP and returns a ready-to-use ' +
          '`adb connect <host>:<port>` command. The bridge admits ONLY keys ' +
          'registered via `POST /user/adb-keys` — with no registered ' +
          'key it returns `412 code:"no_adb_keys"`.',
        params: {
          type: 'object',
          required: ['serial'],
          properties: { serial: { type: 'string' } },
        },
      },
    },
    async (request, reply) => {
      // The bridge admits only the keys of the person currently holding the
      // device. Remote ADB works within a session, so the key list is its
      // scope — no reason for anyone else to connect during that time.
      const keys = await db
        .select({ publicKey: adbKeys.publicKey })
        .from(adbKeys)
        .where(eq(adbKeys.userId, request.user!.sub));

      if (keys.length === 0) {
        return reply.status(412).send({
          error:
            'Nie masz zarejestrowanego klucza ADB. Dodaj zawartosc ~/.android/adbkey.pub w ustawieniach konta.',
          code: 'no_adb_keys',
        });
      }

      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/remote-debug/enable`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ allowedKeys: keys.map((k) => k.publicKey) }),
        }
      );
      if (!res.ok) {
        return reply.status(res.status).send(await res.json());
      }

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'device.remote-debug.enable',
        details: { authorizedKeys: keys.length },
        resourceType: 'device',
        resourceId: request.params.serial,
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      return reply.send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/remote-debug/disable
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/remote-debug/disable',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/remote-debug/disable`,
        { method: 'POST' }
      );
      if (!res.ok) {
        return reply.status(res.status).send(await res.json());
      }

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'device.remote-debug.disable',
        resourceType: 'device',
        resourceId: request.params.serial,
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      return reply.send(await res.json());
    }
  );

  // GET /api/v1/devices/:serial/remote-debug/status
  fastify.get<{ Params: { serial: string } }>(
    '/:serial/remote-debug/status',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/remote-debug/status`
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/inspect/enable — WebView DevTools inspector
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/inspect/enable',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/inspect/enable`,
        { method: 'POST' }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/inspect/at — element under a screen fraction
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/inspect/at',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const { x, y } = (request.body ?? {}) as { x?: number; y?: number };
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/inspect/at`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ x, y }),
        }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/inspect/tree — the page's DOM tree
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/inspect/tree',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/inspect/tree`,
        { method: 'POST' }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/inspect/node — details for a node by path
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/inspect/node',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const { path } = (request.body ?? {}) as { path?: number[] };
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/inspect/node`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path }),
        }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/inspect/disable
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/inspect/disable',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/inspect/disable`,
        { method: 'POST' }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // POST /api/v1/devices/:serial/inspect/devtools — full Chrome DevTools for the
  // page in the phone's WebView. The provider readies the target (taking over from
  // the inspector); we hand the holder a one-time DevTools ticket for the stream
  // port, plus the Chromium revision so the browser loads a matching frontend.
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/inspect/devtools',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const [device] = await db
        .select()
        .from(devices)
        .where(eq(devices.serial, request.params.serial))
        .limit(1);
      if (!device) {
        return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
      }
      // DevTools runs arbitrary JS in the page and reads its storage — only the
      // session holder, with no admin bypass (same rule as the preview ticket).
      const [session] = await db
        .select({ userId: deviceSessions.userId })
        .from(deviceSessions)
        .where(and(eq(deviceSessions.deviceId, device.id), eq(deviceSessions.status, 'active')))
        .limit(1);
      if (!session || session.userId !== request.user!.sub) {
        return reply.status(403).send({ error: 'DevTools wymaga przejęcia urządzenia', code: 'session_required' });
      }
      if (!device.streamUrl) {
        return reply.status(409).send({ error: 'Device has no stream port', code: 'no_stream' });
      }

      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, device.serial)}/inspect/devtools/prepare`,
        { method: 'POST' }
      );
      const body = (await res.json()) as {
        target?: { title: string; url: string };
        package?: string | null;
        revision?: string | null;
      };
      if (!res.ok) return reply.status(res.status).send(body);

      const ticket = await issueDevtoolsTicket(device.serial);
      return reply.send({
        ticket,
        streamUrl: device.streamUrl,
        revision: body.revision ?? null,
        target: body.target,
        package: body.package ?? null,
      });
    }
  );

  // POST /api/v1/devices/:serial/inspect/devtools/close
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/inspect/devtools/close',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/inspect/devtools/close`,
        { method: 'POST' }
      );
      return reply.status(res.status).send(await res.json());
    }
  );

  // Console + storage panels: thin proxies to the provider (JSON through).
  for (const sub of ['console', 'console/eval', 'console/clear', 'storage', 'storage/clear'] as const) {
    fastify.post<{ Params: { serial: string } }>(
      `/:serial/inspect/${sub}`,
      { preHandler: requirePermission('device:control') },
      async (request, reply) => {
        const res = await fetch(
          `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/inspect/${sub}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(request.body ?? {}),
          }
        );
        return reply.status(res.status).send(await res.json());
      }
    );
  }

  // POST /api/v1/devices/:serial/reboot
  fastify.post<{ Params: { serial: string } }>(
    '/:serial/reboot',
    { preHandler: requirePermission('device:control') },
    async (request, reply) => {
      // Only known modes pass through; anything else = a normal reboot to the system.
      const raw = (request.body as { mode?: string } | undefined)?.mode;
      const mode = raw === 'recovery' || raw === 'bootloader' ? raw : undefined;

      const res = await fetch(
        `${deviceUrl(env.PROVIDER_API_URL, request.params.serial)}/reboot`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(mode ? { mode } : {}),
        }
      );

      if (!res.ok) {
        return reply.status(res.status).send(await res.json());
      }

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'device.reboot',
        resourceType: 'device',
        resourceId: request.params.serial,
        details: mode ? { mode } : {},
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      return reply.send(await res.json());
    }
  );
};

export default deviceRoutes;
