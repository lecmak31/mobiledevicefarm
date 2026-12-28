import { checkOpenUrl } from '../services/open-url.js';
import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import { eq, and, desc, gt, ne } from 'drizzle-orm';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { providerBaseFor } from '../messaging/device-subscriber.js';
import { db } from '../db/client.js';
import { devices, deviceSessions, deviceBookings, users } from '../db/schema.js';
import { isAdminRole, resolveViewer, findVisibleDevice } from '../services/device-access.js';
import { touchSessionActivity } from '../services/session-timeout.service.js';
import { startActionCapture } from '../services/artifact.service.js';
import { auditDeviceAction } from '../services/device-audit.service.js';
import { z } from 'zod';
import { captureIosAppBaseline, captureIosCrashBaseline } from '../services/ios-cleanup.service.js';
import { teardownDevice } from '../services/session-teardown.service.js';
import { iosAccessibility, iosAccessibilityChange } from '../services/ios-accessibility.service.js';
import { deviceUrl } from '../provider-url.js';

/**
 * iOS device control — a separate, independent module.
 *
 * We deliberately DON'T mix this with `devices.ts` (Android): iOS has a
 * different protocol (thin input channel + WDA), a different command set and a
 * different lifecycle. What stays shared is auth, RBAC, the pool and the
 * session table — the rest lives here.
 *
 * Hardening (like Android): control requires HOLDING the phone. Without it a
 * permitted user could send input to an iPhone held by someone else. A session
 * is started by `POST /:serial/acquire` and ended by `POST /:serial/release`;
 * input commands check active-session ownership (an admin works without a session).
 */
const iosRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  // The session guard alone doesn't protect acquire or reads: without
  // visibility a user could acquire an iPhone from another team's pool once
  // they learn its serial.
  fastify.addHook('preHandler', async (request, reply) => {
    const serial = (request.params as { serial?: string })?.serial;
    if (!serial || !request.user) return;
    const viewer = await resolveViewer(request.user);
    const device = await findVisibleDevice(viewer, serial);
    if (!device || device.platform !== 'ios') {
      return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
    }
  });

  async function device(serial: string) {
    const [d] = await db
      .select({ id: devices.id, platform: devices.platform, providerId: devices.providerId })
      .from(devices)
      .where(eq(devices.serial, serial))
      .limit(1);
    return d;
  }

  async function sessionOwner(deviceId: string): Promise<string | null> {
    const [s] = await db
      .select({ userId: deviceSessions.userId })
      .from(deviceSessions)
      .where(and(eq(deviceSessions.deviceId, deviceId), eq(deviceSessions.status, 'active')))
      .orderBy(desc(deviceSessions.startedAt))
      .limit(1);
    return s?.userId ?? null;
  }

  /** Session-ownership guard for input commands (admin without a session). */
  async function sessionGuard(request: FastifyRequest<{ Params: { serial: string } }>, reply: FastifyReply) {
    const dev = await device(request.params.serial);
    if (!dev) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
    // Ownership is checked for non-admins; activity is bumped FOR EVERYONE —
    // otherwise an admin's actions don't extend the session (the counter ticks
    // down despite taps).
    if (!isAdminRole(request.user!.role)) {
      const owner = await sessionOwner(dev.id);
      if (owner !== request.user!.sub) {
        return reply.status(403).send({ error: 'Sterowanie iOS wymaga przejęcia', code: 'session_required' });
      }
    }
    // Activity extends the session (guards against the idle timeout).
    void touchSessionActivity(dev.id).catch(() => undefined);
  }

  /** Forward a command to the iOS provider for the given device. */
  async function toProvider(serial: string, path: string, body: unknown) {
    const res = await fetch(`${deviceUrl(providerBaseFor(serial), serial)}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : {} };
  }

  const control = { preHandler: requirePermission('device:control') };
  const controlSession = { preHandler: [requirePermission('device:control'), sessionGuard] };

  fastify.get<{ Params: { serial: string } }>('/:serial/accessibility', control, async (request, reply) => {
    try { return await iosAccessibility(request.params.serial); }
    catch {
      return reply.status(502).send({ error: 'Nie udało się odczytać VoiceOver', code: 'accessibility_unavailable' });
    }
  });

  fastify.post<{ Params: { serial: string } }>('/:serial/accessibility', controlSession, async (request, reply) => {
    const parsed = iosAccessibilityChange.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Validation failed', code: 'validation_failed', details: parsed.error.flatten().fieldErrors });
    const dev = (await device(request.params.serial))!;
    const result = await db.transaction(async tx => {
      // Same lock as release: a change must not arrive after the session is cleaned up.
      await tx.select({ id: devices.id }).from(devices).where(eq(devices.id, dev.id)).for('no key update');
      const [session] = await tx.select().from(deviceSessions).where(and(
        eq(deviceSessions.deviceId, dev.id), eq(deviceSessions.status, 'active'),
      )).limit(1);
      if (!isAdminRole(request.user!.role) && session?.userId !== request.user!.sub) {
        return { status: 403, body: { error: 'Sterowanie iOS wymaga przejęcia', code: 'session_required' } };
      }
      try {
        if (session && !iosAccessibilityChange.safeParse(session.metadata?.iosAccessibilityBaseline).success) {
          const current = await iosAccessibility(request.params.serial);
          await tx.update(deviceSessions).set({ metadata: {
            ...session.metadata, iosAccessibilityBaseline: { voiceOver: current.voiceOver },
          } }).where(eq(deviceSessions.id, session.id));
        }
        return { status: 200, body: await iosAccessibility(request.params.serial, parsed.data) };
      } catch {
        // Keep the snapshot even if the change response is lost: the phone may
        // have already applied it, and it still needs restoring at session end.
        return { status: 502, body: { error: 'Nie udało się potwierdzić zmiany VoiceOver', code: 'accessibility_unavailable' } };
      }
    });
    return reply.status(result.status).send(result.body);
  });

  // POST /api/v1/ios/:serial/acquire — acquire (own session)
  fastify.post<{ Params: { serial: string } }>('/:serial/acquire', control, async (request, reply) => {
    const dev = await device(request.params.serial);
    if (!dev) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
    // The device lock also covers the snapshot and cleanup at release. The
    // unique index alone prevents duplicates, but a second acquire ended in a
    // 500. NO KEY UPDATE allows a concurrent write of an artifact with a
    // foreign key to the device; FOR UPDATE would block a write on a separate
    // connection.
    const result = await db.transaction(async tx => {
      await tx.select({ id: devices.id }).from(devices).where(eq(devices.id, dev.id)).for('no key update');
      const [existing] = await tx.select().from(deviceSessions).where(and(
        eq(deviceSessions.deviceId, dev.id), eq(deviceSessions.status, 'active'),
      )).limit(1);
      // As on Android, an admin must first explicitly release someone else's
      // session; they can't be handed its id as their own.
      if (existing && existing.userId !== request.user!.sub) return null;
      if (existing) return { sessionId: existing.id, created: false };
      const baseline = await captureIosAppBaseline(request.params.serial);
      // Snapshot of crash reports — at release we take what's new (this session's crashes).
      const crashBaseline = await captureIosCrashBaseline(request.params.serial);
      const metadata = {
        ...(baseline ? { appBaseline: baseline } : {}),
        ...(crashBaseline ? { crashBaseline } : {}),
      };
      const [session] = await tx.insert(deviceSessions).values({
        deviceId: dev.id, userId: request.user!.sub, status: 'active',
        usageType: 'manual', startedAt: new Date(),
        metadata: Object.keys(metadata).length ? metadata : null,
      }).returning({ id: deviceSessions.id });
      // Starting the log is best-effort, like cleanup. A provider failure must
      // not leave the user with a false acquire rejection.
      await startActionCapture(request.params.serial, session.id).catch(() => undefined);
      return { sessionId: session.id, created: true };
    });
    if (!result) return reply.status(409).send({ error: 'Urządzenie zajęte', code: 'in_use' });
    const { sessionId } = result;
    if (result.created) await auditDeviceAction(request, request.params.serial, 'device.control.acquire');
    // Someone else's upcoming booking — a "release soon" banner (like Android).
    const [upcoming] = await db
      .select({ startsAt: deviceBookings.startsAt, userName: users.name })
      .from(deviceBookings)
      .innerJoin(users, eq(deviceBookings.userId, users.id))
      .where(and(
        eq(deviceBookings.deviceId, dev.id),
        eq(deviceBookings.status, 'scheduled'),
        gt(deviceBookings.startsAt, new Date()),
        ne(deviceBookings.userId, request.user!.sub),
      ))
      .orderBy(deviceBookings.startsAt)
      .limit(1);
    return reply.send({
      ok: true,
      sessionId,
      nextBooking: upcoming ? { startsAt: upcoming.startsAt, by: upcoming.userName } : null,
    });
  });

  // The id is mandatory: a late exit from an old screen must not end a new
  // session of the same user.
  fastify.post<{ Params: { serial: string } }>('/:serial/release', control, async (request, reply) => {
    const parsed = z.object({ sessionId: z.string().uuid() }).safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Validation failed', code: 'validation_failed', details: parsed.error.flatten().fieldErrors });
    const dev = await device(request.params.serial);
    if (!dev) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
    await db.transaction(async tx => {
      await tx.select({ id: devices.id }).from(devices).where(eq(devices.id, dev.id)).for('no key update');
      const [session] = await tx.select().from(deviceSessions).where(and(
        eq(deviceSessions.id, parsed.data.sessionId), eq(deviceSessions.deviceId, dev.id),
        eq(deviceSessions.status, 'active'), eq(deviceSessions.userId, request.user!.sub),
      )).limit(1);
      if (!session) return;
      const result = await teardownDevice({ serial: request.params.serial,
        sessionId: session.id, deviceId: dev.id, providerId: dev.providerId,
        metadata: session.metadata, platform: 'ios',
      });
      await auditDeviceAction(request, request.params.serial, 'device.control.release', { ...result });
      const now = new Date();
      await tx.update(deviceSessions).set({ status: 'ended', endedAt: now,
        durationSecs: Math.floor((now.getTime() - session.startedAt.getTime()) / 1000),
        metadata: { ...session.metadata, ...(result.cleanup ? { cleanup: result.cleanup } : {}),
          ...(result.restoredAccessibility ? { restoredAccessibility: result.restoredAccessibility } : {}) },
      }).where(eq(deviceSessions.id, session.id));
    });
    return reply.send({ ok: true });
  });

  // Input commands — require holding a session.
  fastify.post<{ Params: { serial: string } }>('/:serial/tap', controlSession, async (request, reply) => {
    const r = await toProvider(request.params.serial, '/tap', request.body);
    return reply.status(r.status).send(r.body);
  });
  fastify.post<{ Params: { serial: string } }>('/:serial/swipe', controlSession, async (request, reply) => {
    const r = await toProvider(request.params.serial, '/swipe', request.body);
    return reply.status(r.status).send(r.body);
  });
  fastify.post<{ Params: { serial: string } }>('/:serial/press', controlSession, async (request, reply) => {
    const r = await toProvider(request.params.serial, '/press', request.body);
    return reply.status(r.status).send(r.body);
  });
  fastify.post<{ Params: { serial: string } }>('/:serial/input', controlSession, async (request, reply) => {
    const r = await toProvider(request.params.serial, '/input', request.body);
    return reply.status(r.status).send(r.body);
  });
  fastify.post<{ Params: { serial: string } }>('/:serial/button', controlSession, async (request, reply) => {
    const r = await toProvider(request.params.serial, '/button', request.body);
    return reply.status(r.status).send(r.body);
  });
  fastify.post<{ Params: { serial: string } }>('/:serial/orientation', controlSession, async (request, reply) => {
    const r = await toProvider(request.params.serial, '/orientation', request.body);
    return reply.status(r.status).send(r.body);
  });
  fastify.post<{ Params: { serial: string } }>('/:serial/openurl', controlSession, async (request, reply) => {
    const checked = checkOpenUrl((request.body as { url?: unknown } | undefined)?.url);
    if (!checked.ok) return reply.status(400).send(checked.body);
    const r = await toProvider(request.params.serial, '/openurl', { url: checked.url });
    return reply.status(r.status).send(r.body);
  });
  // Accessibility navigation over the phone's elements (Inspector service, provider-ios ax-nav.ts).
  const AX_ACTIONS = ['next', 'prev', 'first', 'last', 'activate', 'off'];
  fastify.post<{ Params: { serial: string } }>('/:serial/ax-nav', controlSession, async (request, reply) => {
    const action = (request.body as { action?: unknown } | undefined)?.action;
    if (typeof action !== 'string' || !AX_ACTIONS.includes(action)) {
      return reply.status(400).send({ error: 'Unknown navigation action', code: 'invalid_action' });
    }
    const r = await toProvider(request.params.serial, '/ax-nav', { action });
    return reply.status(r.status).send(r.body);
  });
  fastify.post<{ Params: { serial: string } }>('/:serial/key', controlSession, async (request, reply) => {
    const r = await toProvider(request.params.serial, '/key', request.body);
    return reply.status(r.status).send(r.body);
  });
  // Screen recording: start → JSON, stop → an MP4 file to download.
  fastify.post<{ Params: { serial: string } }>('/:serial/record/start', controlSession, async (request, reply) => {
    const r = await toProvider(request.params.serial, '/record/start', request.body);
    return reply.status(r.status).send(r.body);
  });
  fastify.post<{ Params: { serial: string } }>('/:serial/record/stop', controlSession, async (request, reply) => {
    const res = await fetch(`${deviceUrl(providerBaseFor(request.params.serial), request.params.serial)}/record/stop`, { method: 'POST' });
    if (!res.ok) return reply.status(res.status).send(await res.json().catch(() => ({ error: 'record_stop_failed', code: 'record_stop_failed' })));
    return reply
      .type('video/mp4')
      .header('Content-Disposition', `attachment; filename="ios-recording-${request.params.serial}.mp4"`)
      .send(Buffer.from(await res.arrayBuffer()));
  });

  // Reads (screenshot, UI tree) — permission only, no held session: this is
  // like the live preview (visible without acquiring), not interference with
  // the phone.
  fastify.get<{ Params: { serial: string } }>('/:serial/screenshot', control, async (request, reply) => {
    const dev = await device(request.params.serial);
    if (!dev) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
    const res = await fetch(`${deviceUrl(providerBaseFor(request.params.serial), request.params.serial)}/screenshot`);
    if (!res.ok) return reply.status(res.status).send({ error: 'screenshot_failed', code: 'screenshot_failed' });
    return reply.type('image/png').send(Buffer.from(await res.arrayBuffer()));
  });
  fastify.get<{ Params: { serial: string }; Querystring: { after?: string } }>('/:serial/syslog/tail', control, async (request, reply) => {
    const dev = await device(request.params.serial);
    if (!dev) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
    const qs = new URLSearchParams();
    if (request.query.after) qs.set('after', request.query.after);
    const res = await fetch(`${deviceUrl(providerBaseFor(request.params.serial), request.params.serial)}/syslog/tail?${qs}`);
    const text = await res.text();
    return reply.status(res.status).send(text ? JSON.parse(text) : {});
  });
  fastify.get<{ Params: { serial: string } }>('/:serial/source', control, async (request, reply) => {
    const dev = await device(request.params.serial);
    if (!dev) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
    const res = await fetch(`${deviceUrl(providerBaseFor(request.params.serial), request.params.serial)}/source`);
    const text = await res.text();
    return reply.status(res.status).send(text ? JSON.parse(text) : {});
  });
  // Accessibility audit of the current screen (a read — the WCAG engine shared with the provider).
  fastify.get<{ Params: { serial: string } }>('/:serial/a11y-audit', control, async (request, reply) => {
    const dev = await device(request.params.serial);
    if (!dev) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
    const res = await fetch(`${deviceUrl(providerBaseFor(request.params.serial), request.params.serial)}/a11y-audit`, {
      // Above the provider's 30 s WDA limit, so its own error message gets through.
      signal: AbortSignal.timeout(40_000),
    });
    const text = await res.text();
    return reply.status(res.status).send(text ? JSON.parse(text) : {});
  });
  fastify.get<{ Params: { serial: string } }>('/:serial/info', control, async (request, reply) => {
    const dev = await device(request.params.serial);
    if (!dev) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
    try {
      const res = await fetch(`${deviceUrl(providerBaseFor(request.params.serial), request.params.serial)}/info`, {
        signal: AbortSignal.timeout(12_000),
      });
      const text = await res.text();
      return reply.status(res.status).send(text ? JSON.parse(text) : {});
    } catch (err) {
      const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      request.log.warn({ err, serial: request.params.serial }, 'Failed to fetch iOS device info');
      return reply.status(timeout ? 504 : 502).send({
        error: timeout ? 'Przekroczono czas pobierania informacji o urządzeniu' : 'Provider iOS jest niedostępny',
        code: timeout ? 'info_timeout' : 'info_unavailable',
      });
    }
  });

  // Apps: listing is a read (permission), launch/uninstall/install are
  // interference with the phone → they require holding a session (like input).
  fastify.get<{ Params: { serial: string } }>('/:serial/apps', control, async (request, reply) => {
    const dev = await device(request.params.serial);
    if (!dev) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
    const res = await fetch(`${deviceUrl(providerBaseFor(request.params.serial), request.params.serial)}/apps`);
    const text = await res.text();
    return reply.status(res.status).send(text ? JSON.parse(text) : {});
  });
  fastify.post<{ Params: { serial: string } }>('/:serial/launch', controlSession, async (request, reply) => {
    const r = await toProvider(request.params.serial, '/launch', request.body);
    return reply.status(r.status).send(r.body);
  });
  fastify.post<{ Params: { serial: string } }>('/:serial/uninstall', controlSession, async (request, reply) => {
    const r = await toProvider(request.params.serial, '/uninstall', request.body);
    return reply.status(r.status).send(r.body);
  });
  // .ipa install — a raw stream to the provider (the octet-stream parser in
  // app.ts leaves `request.raw` untouched), file name in the query.
  fastify.post<{ Params: { serial: string }; Querystring: { name?: string } }>(
    '/:serial/install',
    controlSession,
    async (request, reply) => {
      const name = encodeURIComponent(request.query.name ?? 'app.ipa');
      const res = await fetch(
        `${deviceUrl(providerBaseFor(request.params.serial), request.params.serial)}/install?name=${name}`,
        { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: request.raw, duplex: 'half' },
      );
      const text = await res.text();
      return reply.status(res.status).send(text ? JSON.parse(text) : {});
    },
  );
};

export default iosRoutes;
