import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { devices, deviceSessions, users } from '../src/db/schema.js';

/**
 * Control requires holding the phone.
 *
 * The preview (scrcpy) is protected by a stream ticket — only the session owner
 * gets one. But commands over HTTP routes (`input`, `keyevent`, `shell`,
 * files...) checked only permission and visibility, so an authorized user could
 * send input to a phone held by someone else without acquiring it. This test
 * ensures a device mutation without one's own active session gets a 403 — while
 * the session owner passes.
 */
describe('Strażnik sesji na trasach sterujących', () => {
  let app: FastifyInstance;
  let ownerToken: string;
  let otherToken: string;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    globalThis.fetch = realFetch;
  });

  async function login(email: string): Promise<string> {
    await createUser({ email, name: email, password: 'securePassword123' });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: 'securePassword123' },
    });
    return JSON.parse(res.body).accessToken;
  }

  beforeEach(async () => {
    await resetDatabase();

    ownerToken = await login('wlasciciel@example.com');
    otherToken = await login('obcy@example.com');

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

    // The owner holds the session; the stranger doesn't, though they can see the phone (common pool).
    const [owner] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, 'wlasciciel@example.com'));
    await db
      .insert(deviceSessions)
      .values({ deviceId: device.id, userId: owner.id, status: 'active' });

    // The provider isn't running in tests — we fake its response (shaped like
    // the baseline snapshots) so the owner and acquire paths run to the end
    // instead of failing on the missing network.
    globalThis.fetch = (async () =>
      Response.json({ packages: [], report: { uninstalled: [], failed: [] } })) as typeof fetch;
  });

  it('odrzuca komendę od kogoś, kto nie trzyma telefonu (403 session_required)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/keyevent',
      headers: { authorization: `Bearer ${otherToken}` },
      payload: { keycode: 3 },
    });
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).code).toBe('session_required');
  });

  it('przepuszcza komendę od właściciela sesji', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/keyevent',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { keycode: 3 },
    });
    expect(res.statusCode).not.toBe(403);
  });

  it('nie blokuje przejęcia — acquire nie wymaga wcześniejszej sesji', async () => {
    // A fresh phone nobody holds: a stranger must be able to acquire it.
    await db
      .insert(devices)
      .values({
        poolId: await commonPoolId(),
        serial: 'WOLNY1',
        platform: 'android',
        status: 'online',
        streamUrl: 'ws://localhost:7400',
      });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/WOLNY1/control',
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect(res.statusCode).not.toBe(403);
  });
});
