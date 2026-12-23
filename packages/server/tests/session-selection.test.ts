import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq, and } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { devices, deviceSessions } from '../src/db/schema.js';

/**
 * Picking the session when releasing a device.
 *
 * An unordered query returns an arbitrary row — with two active sessions on the
 * same device, release hit a random one. The effect only shows up later:
 * cleanup took the state snapshot from the wrong session, so the phone returned
 * to the pool with the previous tester's settings.
 */
describe('Device session selection', () => {
  let app: FastifyInstance;
  let token: string;
  let deviceId: string;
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

    await createUser({ email: 'qa@example.com', name: 'QA', password: 'securePassword123' });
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
        status: 'online',
        streamUrl: 'ws://localhost:7400',
      })
      .returning();
    deviceId = device.id;

    // Provider odpowiada byle czym — sprawdzamy decyzje serwera.
    globalThis.fetch = (async () => Response.json({ packages: [], report: { uninstalled: [], failed: [] } })) as typeof fetch;
  });

  const active = () =>
    db
      .select()
      .from(deviceSessions)
      .where(and(eq(deviceSessions.deviceId, deviceId), eq(deviceSessions.status, 'active')));

  it('acquiring again does not leave two active sessions', async () => {
    // A leftover active session isn't just a mess in the stats: the next
    // release can hit exactly that one.
    await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${token}` },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(await active()).toHaveLength(1);
  });

  it('no active session remains after release', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${token}` },
    });

    const release = await app.inject({
      method: 'DELETE',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(release.statusCode).toBe(200);
    expect(await active()).toHaveLength(0);
  });

  it('a released session has its duration recorded', async () => {
    // Without this, usage stats count sessions with no length and analytics
    // shows an average of nothing.
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${token}` },
    });
    const id = JSON.parse(res.body).session.id;

    await app.inject({
      method: 'DELETE',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${token}` },
    });

    const [session] = await db
      .select()
      .from(deviceSessions)
      .where(eq(deviceSessions.id, id));
    expect(session.status).toBe('ended');
    expect(session.durationSecs).not.toBeNull();
  });

  it('two concurrent acquires give one session', async () => {
    // React strict mode mounts the screen twice, so two requests fire at once.
    // An "is anyone already holding it" check in app code doesn't catch this:
    // both see no session. A DB index enforces it.
    const [a, b] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v1/devices/TEST123/control',
        headers: { authorization: `Bearer ${token}` },
      }),
      app.inject({
        method: 'POST',
        url: '/api/v1/devices/TEST123/control',
        headers: { authorization: `Bearer ${token}` },
      }),
    ]);

    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(await active()).toHaveLength(1);
  });

  it('a second release is not an error', async () => {
    // Leaving the screen releases the device; clicking "Release" right after
    // hit a missing session and showed an error, even though the goal was met.
    await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${token}` },
    });

    const first = await app.inject({
      method: 'DELETE',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${token}` },
    });
    const second = await app.inject({
      method: 'DELETE',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(JSON.parse(second.body).alreadyReleased).toBe(true);
  });

  /**
   * Emergency release by an admin.
   *
   * A phone moved to another pool during someone's work could get stuck for
   * good: the worker lost visibility (404 on release), and the admin had NO
   * session of their own, so the route answered "already released" and did
   * nothing. The device stayed busy until the idle limit.
   */
  it("an admin releases someone else's session", async () => {
    const colleague = await createUser({
      email: 'kolega@example.com',
      name: 'Kolega',
      password: 'securePassword123',
    });
    await db.insert(deviceSessions).values({
      deviceId,
      userId: colleague.id,
      status: 'active',
      lastActivityAt: new Date(),
    });

    const admin = await createUser(
      { email: 'szef@example.com', name: 'Szef', password: 'securePassword123' },
      { role: 'admin' }
    );
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'szef@example.com', password: 'securePassword123' },
    });
    const adminToken = JSON.parse(loginRes.body).accessToken;

    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${adminToken}` },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).forcedRelease).toBe(true);
    expect(await active()).toHaveLength(0);
    expect(admin.id).toBeTruthy();
  });

  it("a regular user cannot release someone else's session", async () => {
    // Emergency release is for admins; a colleague can't interrupt someone
    // else's work with one click.
    const colleague = await createUser({
      email: 'kolega2@example.com',
      name: 'Kolega',
      password: 'securePassword123',
    });
    await db.insert(deviceSessions).values({
      deviceId,
      userId: colleague.id,
      status: 'active',
      lastActivityAt: new Date(),
    });

    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).alreadyReleased).toBe(true);
    expect(await active(), 'cudza sesja została zamknięta').toHaveLength(1);
  });

});
