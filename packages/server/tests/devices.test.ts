import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users, devices, deviceSessions, auditLogs } from '../src/db/schema.js';

describe('Device Routes (integration)', () => {
  let app: FastifyInstance;
  let accessToken: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();

    // Register and login a test user
    await createUser({
        email: 'dev@example.com',
        name: 'Developer',
        password: 'securePassword123',
      });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        email: 'dev@example.com',
        password: 'securePassword123',
      },
    });

    accessToken = JSON.parse(loginRes.body).accessToken;

    // Insert a test device
    await db.insert(devices).values({
      poolId: await commonPoolId(),
      poolId: await commonPoolId(),
      serial: 'TEST123',
      platform: 'android',
      model: 'Pixel 7',
      manufacturer: 'Google',
      sdkVersion: '34',
      osVersion: '14',
      status: 'online',
      streamUrl: 'ws://localhost:7400',
    });
  });

  describe('GET /api/v1/devices', () => {
    it('lists devices', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/devices',
        headers: { authorization: `Bearer ${accessToken}` },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.devices).toHaveLength(1);
      expect(body.devices[0].serial).toBe('TEST123');
      expect(body.devices[0].model).toBe('Pixel 7');
    });

    it('rejects unauthenticated request', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/devices',
      });

      expect(res.statusCode).toBe(401);
    });
  });

  describe('stabilność kolejności', () => {
    it('zwraca urządzenia w tej samej kolejności przy powtórzonych zapytaniach', async () => {
      // Without ORDER BY, PostgreSQL returns rows in physical order, which
      // shifts on every UPDATE. The heartbeat rewrites a device's row every 5 s,
      // so a list refreshed every 3 s jumped around in front of the user.
      await db.insert(devices).values([
        { serial: 'ZZZ999', platform: 'android', model: 'Alpha', status: 'online' },
        { serial: 'AAA111', platform: 'android', model: 'Zeta', status: 'online' },
        { serial: 'MMM555', platform: 'android', model: 'Alpha', status: 'offline' },
      ]);

      const fetchOrder = async () => {
        const res = await app.inject({
          method: 'GET',
          url: '/api/v1/devices',
          headers: { authorization: `Bearer ${accessToken}` },
        });
        return JSON.parse(res.body).devices.map((d: any) => d.serial);
      };

      const first = await fetchOrder();

      // Updates between reads reproduce what the heartbeat does.
      for (const serial of ['ZZZ999', 'AAA111', 'MMM555']) {
        await db
          .update(devices)
          .set({ lastHeartbeat: new Date() })
          .where(eq(devices.serial, serial));
      }

      expect(await fetchOrder()).toEqual(first);
    });

    it('sortuje po modelu, a serial rozstrzyga remisy', async () => {
      // Two units of the same model must have a stable order relative to each
      // other — the model alone isn't enough for that.
      const pool = await commonPoolId();
      await db.insert(devices).values([
        { serial: 'BBB222', platform: 'android', model: 'Alpha', status: 'online', poolId: pool },
        { serial: 'AAA111', platform: 'android', model: 'Alpha', status: 'online', poolId: pool },
        { serial: 'CCC333', platform: 'android', model: 'Beta', status: 'online', poolId: pool },
      ]);

      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/devices',
        headers: { authorization: `Bearer ${accessToken}` },
      });
      const serials = JSON.parse(res.body).devices.map((d: any) => d.serial);

      // TEST123 (model 'Pixel 7') is added by beforeEach — what matters is the
      // order within the Alpha model and that Beta comes after Alpha.
      expect(serials.indexOf('AAA111')).toBeLessThan(serials.indexOf('BBB222'));
      expect(serials.indexOf('BBB222')).toBeLessThan(serials.indexOf('CCC333'));
    });
  });

  describe('GET /api/v1/devices/:serial', () => {
    it('returns device details', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/devices/TEST123',
        headers: { authorization: `Bearer ${accessToken}` },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.device.serial).toBe('TEST123');
      expect(body.activeSession).toBeNull();
    });

    it('returns 404 for unknown device', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/devices/UNKNOWN',
        headers: { authorization: `Bearer ${accessToken}` },
      });

      expect(res.statusCode).toBe(404);
    });
  });

  describe('Wycofanie urządzenia (retire/restore)', () => {
    // Retiring requires the device:manage permission — i.e. an admin.
    async function getAdminToken(): Promise<string> {
      await createUser(
        { email: 'admin@example.com', name: 'Admin QA', password: 'securePassword123' },
        { role: 'admin' }
      );
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'admin@example.com', password: 'securePassword123' },
      });
      return JSON.parse(res.body).accessToken;
    }

    async function setOffline() {
      await db
        .update(devices)
        .set({ status: 'offline' })
        .where(eq(devices.serial, 'TEST123'));
    }

    it('wycofuje offline: znika z listy, jest pod ?retired=true, ma retiredAt', async () => {
      const tok = await getAdminToken();
      await setOffline();
      const del = await app.inject({
        method: 'DELETE',
        url: '/api/v1/devices/TEST123',
        headers: { authorization: `Bearer ${tok}` },
      });
      expect(del.statusCode).toBe(200);
      expect(JSON.parse(del.body).device.retiredAt).toBeTruthy();

      const list = await app.inject({
        method: 'GET',
        url: '/api/v1/devices',
        headers: { authorization: `Bearer ${tok}` },
      });
      expect(JSON.parse(list.body).devices.some((d: any) => d.serial === 'TEST123')).toBe(false);

      const retiredRes = await app.inject({
        method: 'GET',
        url: '/api/v1/devices?retired=true',
        headers: { authorization: `Bearer ${tok}` },
      });
      expect(JSON.parse(retiredRes.body).devices.some((d: any) => d.serial === 'TEST123')).toBe(true);
    });

    it('nie wycofuje urządzenia, które nie jest offline', async () => {
      const tok = await getAdminToken();
      // TEST123 starts out as online
      const del = await app.inject({
        method: 'DELETE',
        url: '/api/v1/devices/TEST123',
        headers: { authorization: `Bearer ${tok}` },
      });
      expect(del.statusCode).toBe(409);
    });

    it('zwykły użytkownik nie może wycofać urządzenia', async () => {
      await setOffline();
      const del = await app.inject({
        method: 'DELETE',
        url: '/api/v1/devices/TEST123',
        headers: { authorization: `Bearer ${accessToken}` }, // tester
      });
      expect(del.statusCode).toBe(403);
    });

    it('przywraca wycofane — wraca na listę', async () => {
      const tok = await getAdminToken();
      await setOffline();
      await app.inject({
        method: 'DELETE',
        url: '/api/v1/devices/TEST123',
        headers: { authorization: `Bearer ${tok}` },
      });
      const restore = await app.inject({
        method: 'POST',
        url: '/api/v1/devices/TEST123/restore',
        headers: { authorization: `Bearer ${tok}` },
      });
      expect(restore.statusCode).toBe(200);
      expect(JSON.parse(restore.body).device.retiredAt).toBeNull();

      const list = await app.inject({
        method: 'GET',
        url: '/api/v1/devices',
        headers: { authorization: `Bearer ${tok}` },
      });
      expect(JSON.parse(list.body).devices.some((d: any) => d.serial === 'TEST123')).toBe(true);
    });
  });

  describe('Device control flow (acquire → release)', () => {
    it('acquires and releases device with session tracking', async () => {
      // Acquire
      const acquireRes = await app.inject({
        method: 'POST',
        url: '/api/v1/devices/TEST123/control',
        headers: { authorization: `Bearer ${accessToken}` },
      });

      expect(acquireRes.statusCode).toBe(201);
      const acquireBody = JSON.parse(acquireRes.body);
      expect(acquireBody.session).toBeDefined();
      expect(acquireBody.streamUrl).toBe('ws://localhost:7400');

      // Device should now be busy
      const detailsRes = await app.inject({
        method: 'GET',
        url: '/api/v1/devices/TEST123',
        headers: { authorization: `Bearer ${accessToken}` },
      });
      const detailsBody = JSON.parse(detailsRes.body);
      expect(detailsBody.device.status).toBe('busy');
      expect(detailsBody.activeSession).not.toBeNull();

      // The same user can re-acquire the device — the old session is closed and
      // a new one created. Deliberate behavior from dae6bd9 ("allow same user to
      // re-acquire device with stale session"), so a page refresh or dropped
      // connection doesn't lock the user out of their own device. The 409
      // refusal applies only to a different user — see the test below.
      const reacquireRes = await app.inject({
        method: 'POST',
        url: '/api/v1/devices/TEST123/control',
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(reacquireRes.statusCode).toBe(201);
      const reacquireBody = JSON.parse(reacquireRes.body);
      expect(reacquireBody.session.id).not.toBe(acquireBody.session.id);

      // Release
      const releaseRes = await app.inject({
        method: 'DELETE',
        url: '/api/v1/devices/TEST123/control',
        headers: { authorization: `Bearer ${accessToken}` },
      });

      expect(releaseRes.statusCode).toBe(200);
      const releaseBody = JSON.parse(releaseRes.body);
      expect(releaseBody.durationSecs).toBeTypeOf('number');

      // Device should be online again
      const afterRes = await app.inject({
        method: 'GET',
        url: '/api/v1/devices/TEST123',
        headers: { authorization: `Bearer ${accessToken}` },
      });
      const afterBody = JSON.parse(afterRes.body);
      expect(afterBody.device.status).toBe('online');
      expect(afterBody.activeSession).toBeNull();
    });

    it('zwolnienie rozłącza widzów strumienia na providerze', async () => {
      // Control goes over a WebSocket straight to the provider, and the ticket
      // only protects establishing the connection. Without disconnecting, a
      // separate open window kept clicking on the phone after the session was
      // released — so releasing must call the provider to close the viewers.
      const calls: string[] = [];
      const fetchMock = vi.fn(async (url: unknown) => {
        calls.push(String(url));
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
          text: async () => '',
          arrayBuffer: async () => new ArrayBuffer(0),
        } as unknown as Response;
      });
      vi.stubGlobal('fetch', fetchMock);
      try {
        await app.inject({
          method: 'POST',
          url: '/api/v1/devices/TEST123/control',
          headers: { authorization: `Bearer ${accessToken}` },
        });
        await app.inject({
          method: 'DELETE',
          url: '/api/v1/devices/TEST123/control',
          headers: { authorization: `Bearer ${accessToken}` },
        });
        expect(
          calls.some((u) => u.includes('/devices/TEST123/stream/disconnect'))
        ).toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('rejects acquiring offline device', async () => {
      // Set device offline
      await db
        .update(devices)
        .set({ status: 'offline' })
        .where(eq(devices.serial, 'TEST123'));

      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/devices/TEST123/control',
        headers: { authorization: `Bearer ${accessToken}` },
      });

      expect(res.statusCode).toBe(409);
    });

    it('logs device acquire/release in audit', async () => {
      // Acquire
      await app.inject({
        method: 'POST',
        url: '/api/v1/devices/TEST123/control',
        headers: { authorization: `Bearer ${accessToken}` },
      });

      // Release
      await app.inject({
        method: 'DELETE',
        url: '/api/v1/devices/TEST123/control',
        headers: { authorization: `Bearer ${accessToken}` },
      });

      const logs = await db.select().from(auditLogs);
      const actions = logs.map((l) => l.action);

      expect(actions).toContain('device.control.acquire');
      expect(actions).toContain('device.control.release');
    });
  });
});
