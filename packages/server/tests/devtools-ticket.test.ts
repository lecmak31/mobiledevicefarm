import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { db } from '../src/db/client.js';
import { devices } from '../src/db/schema.js';
import { getRedis } from '../src/messaging/redis.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';

/** Full Chrome DevTools: a separate one-time ticket, only for the session holder. */
describe('Full DevTools - ticket', () => {
  let app: FastifyInstance;
  let owner: string;
  let other: string;
  const realFetch = globalThis.fetch;
  let providerReply: () => Response;

  beforeAll(async () => { app = await buildApp(); });
  afterAll(async () => { await app.close(); });
  afterEach(() => { globalThis.fetch = realFetch; });

  const login = async (email: string) =>
    (await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login: email, password: 'securePassword123' } })).json().accessToken as string;
  const call = (url: string, token: string) =>
    app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` } });

  beforeEach(async () => {
    await resetDatabase();
    await createUser({ email: 'a@example.com', name: 'a', password: 'securePassword123' }, { role: 'tester' });
    await createUser({ email: 'b@example.com', name: 'b', password: 'securePassword123' }, { role: 'tester' });
    owner = await login('a@example.com');
    other = await login('b@example.com');
    await db.insert(devices).values({ poolId: await commonPoolId(), serial: 'AND1', status: 'online', streamUrl: 'wss://10.0.0.5:28004' });
    providerReply = () => Response.json({ target: { title: 'Shop', url: 'https://shop.example/' }, package: 'com.shop', revision: 'abc1234' });
    globalThis.fetch = (async (input: unknown) => {
      if (String(input).includes('/inspect/devtools/prepare')) return providerReply();
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;
    expect((await call('/api/v1/devices/AND1/control', owner)).statusCode).toBeLessThan(300);
  });

  it('the session holder gets a DevTools ticket (not a preview ticket) and the frontend revision', async () => {
    const res = await call('/api/v1/devices/AND1/inspect/devtools', owner);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ streamUrl: 'wss://10.0.0.5:28004', revision: 'abc1234', package: 'com.shop' });
    expect(await getRedis().get(`mdf:devtools-ticket:${body.ticket}`)).toBe('AND1');
    expect(await getRedis().get(`mdf:stream-ticket:${body.ticket}`)).toBeNull();
  });

  it('someone without a session on the phone - 403, no ticket', async () => {
    const res = await call('/api/v1/devices/AND1/inspect/devtools', other);
    expect(res.statusCode).toBe(403);
    expect(res.json().ticket).toBeUndefined();
  });

  it('no debuggable WebView - the 409 from the provider is passed on, no ticket', async () => {
    providerReply = () => Response.json({ error: 'none', code: 'no_webview' }, { status: 409 });
    const res = await call('/api/v1/devices/AND1/inspect/devtools', owner);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'no_webview' });
    expect(res.json().ticket).toBeUndefined();
  });
});
