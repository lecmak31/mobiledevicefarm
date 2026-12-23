import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq, and } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { devices, deviceSessions } from '../src/db/schema.js';
import { expireIdleSessions } from '../src/services/session-timeout.service.js';
import { handleHeartbeat } from '../src/messaging/device-subscriber.js';

/**
 * Expiring idle sessions.
 *
 * The limit used to count from device checkout, so a long session was cut off
 * mid-work and looked like a crash. A session should expire when nobody is
 * using it, not simply from age.
 */
describe('Extending sessions through activity', () => {
  let app: FastifyInstance;
  let token: string;
  let deviceId: string;
  let userId: string;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    globalThis.fetch = realFetch;
  });

  beforeEach(async () => {
    await resetDatabase();

    const user = await createUser({
      email: 'qa@example.com',
      name: 'QA',
      password: 'securePassword123',
    });
    userId = user.id;

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'qa@example.com', password: 'securePassword123' },
    });
    token = JSON.parse(res.body).accessToken;

    const [device] = await db
      .insert(devices)
      .values({
        poolId: await commonPoolId(),
        serial: 'TEST123',
        platform: 'android',
        status: 'busy',
        streamUrl: 'ws://localhost:7400',
      })
      .returning();
    deviceId = device.id;

    globalThis.fetch = (async () =>
      Response.json({ packages: [], report: { uninstalled: [], failed: [] } })) as typeof fetch;
  });

  /** Session started long ago, with the last activity `minut` ago. */
  async function session(minutesSinceActivity: number, minutesSinceStart = 120) {
    const now = Date.now();
    const [s] = await db
      .insert(deviceSessions)
      .values({
        deviceId,
        userId,
        status: 'active',
        startedAt: new Date(now - minutesSinceStart * 60_000),
        lastActivityAt: new Date(now - minutesSinceActivity * 60_000),
      })
      .returning();
    return s;
  }

  const state = async (id: string) => {
    const [s] = await db.select().from(deviceSessions).where(eq(deviceSessions.id, id));
    return s;
  };

  it('does not close a long session someone is actively working in', async () => {
    // Heart of the bug: two hours of work, last activity a minute ago.
    const s = await session(1, 120);

    expect(await expireIdleSessions(30)).toBe(0);
    expect((await state(s.id)).status).toBe('active');
  });

  it('closes a session with no activity and returns the device', async () => {
    const s = await session(45, 120);

    expect(await expireIdleSessions(30)).toBe(1);

    const after = await state(s.id);
    expect(after.status).toBe('timed_out');
    expect(after.endedAt).not.toBeNull();
    // Without a duration the session drops out of usage stats.
    expect(after.durationSecs).toBeGreaterThan(0);

    const [d] = await db.select().from(devices).where(eq(devices.id, deviceId));
    expect(d.status).toBe('online');
  });

  it('an action on the device extends the session', async () => {
    const s = await session(45, 120);

    await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/keyevent',
      headers: { authorization: `Bearer ${token}` },
      payload: { keycode: 3 },
    });

    expect(await expireIdleSessions(30)).toBe(0);
    expect((await state(s.id)).lastActivityAt.getTime()).toBeGreaterThan(
      Date.now() - 60_000
    );
  });

  it('merely polling for state does not extend the session', async () => {
    // The device screen polls state every 15 s. If that counted as work, a
    // tab left open overnight would hold the phone until morning.
    const s = await session(45, 120);
    const before = (await state(s.id)).lastActivityAt.getTime();

    await app.inject({
      method: 'GET',
      url: '/api/v1/devices/TEST123',
      headers: { authorization: `Bearer ${token}` },
    });

    expect((await state(s.id)).lastActivityAt.getTime()).toBe(before);
    expect(await expireIdleSessions(30)).toBe(1);
  });

  it('a touch in the preview and adb traffic extend the session', async () => {
    // Work done only in the stream view or console leaves no request on the
    // server — the provider reports it in the heartbeat.
    const s = await session(45, 120);

    await handleHeartbeat({ serial: 'TEST123', timestamp: Date.now(), activity: true });

    expect(await expireIdleSessions(30)).toBe(0);
    expect((await state(s.id)).lastActivityAt.getTime()).toBeGreaterThan(
      Date.now() - 60_000
    );
  });

  it('a heartbeat without activity extends nothing', async () => {
    // The phone beats every five seconds whether or not anyone is there.
    // If a bare heartbeat counted as work, the limit would never fire.
    const s = await session(45, 120);
    const before = (await state(s.id)).lastActivityAt.getTime();

    await handleHeartbeat({ serial: 'TEST123', timestamp: Date.now() });

    expect((await state(s.id)).lastActivityAt.getTime()).toBe(before);
    expect(await expireIdleSessions(30)).toBe(1);
  });

  /**
   * Expiry cleans up the phone just like a manual release.
   *
   * This path used to only flip the status in the DB — the phone was left with
   * apps open and a video playing, and nobody around to notice it.
   */
  it('cleans up the device on idle expiry', async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (url: any) => {
      calls.push(String(url));
      return Response.json({
        report: {
          uninstalled: [],
          failed: [],
          clipboardCleared: true,
          returnedHome: true,
          mediaPaused: true,
          stopped: ['com.google.android.youtube'],
          durationMs: 12,
        },
      });
    }) as typeof fetch;

    const s = await session(45, 120);
    await expireIdleSessions(30);

    expect(
      calls.some((u) => u.includes('/cleanup')),
      'wygaśnięcie sesji nie posprzątało telefonu'
    ).toBe(true);

    const after = await state(s.id);
    expect(after.status).toBe('timed_out');
    expect((after.metadata as any)?.cleanup?.stopped).toContain('com.google.android.youtube');
  });

  it('a cleanup failure does not block releasing the device', async () => {
    // A phone cut off from the provider still has to return to the pool —
    // otherwise one failure removes the device from the farm for good.
    globalThis.fetch = (async () => {
      throw new Error('provider nie odpowiada');
    }) as typeof fetch;

    const s = await session(45, 120);
    expect(await expireIdleSessions(30)).toBe(1);

    expect((await state(s.id)).status).toBe('timed_out');
    const [d] = await db.select().from(devices).where(eq(devices.id, deviceId));
    expect(d.status).toBe('online');
  });

  it('iOS heartbeat stores SIM and battery, and a partial read keeps the previous values', async () => {
    await db.update(devices).set({ platform: 'ios' }).where(eq(devices.id, deviceId));
    await handleHeartbeat({ serial: 'TEST123', timestamp: Date.now(), health: {
      batteryLevel: 100, batteryPowered: true, batteryTemperature: null, storageUsedPercent: 16,
      sim: { slots: [], hasCard: false },
    } });
    await handleHeartbeat({ serial: 'TEST123', timestamp: Date.now(), health: { batteryTemperature: null } });
    const [device] = await db.select().from(devices).where(eq(devices.id, deviceId));
    expect(device).toMatchObject({ batteryLevel: 100, batteryPowered: true, batteryTemperature: null,
      storageUsedPercent: 16, sim: { slots: [], hasCard: false }, status: 'busy' });
  });

});
