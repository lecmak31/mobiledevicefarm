import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { db } from '../src/db/client.js';
import { devices } from '../src/db/schema.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { handleDeviceState } from '../src/messaging/device-subscriber.js';

/** iPhone fast preview: the provider announces the H.264 WS, the ticket route hands it out. */
describe('Szybki podgląd iPhone’a (H.264)', () => {
  let app: FastifyInstance;
  let token: string;
  const realFetch = globalThis.fetch;

  beforeAll(async () => { app = await buildApp(); });
  afterAll(async () => { await app.close(); });
  afterEach(() => { globalThis.fetch = realFetch; });

  beforeEach(async () => {
    await resetDatabase();
    await createUser({ email: 'qa@example.com', name: 'qa', password: 'securePassword123' }, { role: 'tester' });
    token = (await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login: 'qa@example.com', password: 'securePassword123' } })).json().accessToken;
    await db.insert(devices).values({ poolId: await commonPoolId(), serial: 'IOS1', platform: 'ios', status: 'online', streamUrl: 'http://127.0.0.1:27905/devices/IOS1/mjpeg' });
    globalThis.fetch = (async () => Response.json({ ok: true, apps: [] })) as unknown as typeof fetch;
    expect((await call('/api/v1/ios/IOS1/acquire')).statusCode).toBeLessThan(300);
  });

  const call = (url: string) => app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` } });
  const announce = (extra: object) =>
    handleDeviceState({
      serial: 'IOS1', status: 'busy', providerId: 'ios-test', platform: 'ios',
      apiBaseUrl: 'http://127.0.0.1:27905', streamUrl: 'http://127.0.0.1:27905/devices/IOS1/mjpeg',
      properties: { model: 'iPhone 17', manufacturer: 'Apple', marketName: 'iPhone 17', sdkVersion: null, osVersion: '26.0', abi: 'arm64', displayWidth: 402, displayHeight: 874 },
      timestamp: Date.now(), ...extra,
    } as never);

  it('bilet niesie adres H.264, gdy provider przechwytuje obraz', async () => {
    await announce({ videoStreamUrl: 'ws://10.0.0.5:27906/devices/IOS1/video' });
    const res = await call('/api/v1/devices/IOS1/stream-ticket');
    expect(res.statusCode).toBe(200);
    expect(res.json().videoStreamUrl).toBe('ws://10.0.0.5:27906/devices/IOS1/video');
  });

  it('bez przechwytywania — null, więc przeglądarka zostaje przy MJPEG', async () => {
    await announce({ videoStreamUrl: 'ws://10.0.0.5:27906/devices/IOS1/video' });
    await new Promise((r) => setTimeout(r, 2));
    await announce({});
    expect((await call('/api/v1/devices/IOS1/stream-ticket')).json().videoStreamUrl).toBeNull();
  });
});
