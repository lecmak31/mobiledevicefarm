import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { db } from '../src/db/client.js';
import { devices } from '../src/db/schema.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';

/** Accessibility navigation on an iPhone: only the session holder, only known actions. */
describe('iPhone element navigation (server)', () => {
  let app: FastifyInstance;
  let token: string;
  let sent: unknown[];
  const realFetch = globalThis.fetch;

  beforeAll(async () => { app = await buildApp(); });
  afterAll(async () => { await app.close(); });
  afterEach(() => { globalThis.fetch = realFetch; });
  beforeEach(async () => {
    await resetDatabase();
    await createUser({ email: 'qa@example.com', name: 'qa', password: 'securePassword123' }, { role: 'tester' });
    token = (await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login: 'qa@example.com', password: 'securePassword123' } })).json().accessToken;
    await db.insert(devices).values({ poolId: await commonPoolId(), serial: 'IOS1', platform: 'ios', status: 'online' });
    sent = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      if (String(input).endsWith('/ax-nav')) {
        sent.push(JSON.parse(String(init?.body)));
        return Response.json({ description: 'FaceTime' });
      }
      return Response.json({ ok: true, apps: [] });
    }) as typeof fetch;
  });
  const call = (url: string, payload?: object) => app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload });

  it('without a session - 403, nothing goes to the phone', async () => {
    expect((await call('/api/v1/ios/IOS1/ax-nav', { action: 'next' })).statusCode).toBe(403);
    expect(sent).toEqual([]);
  });

  it('with a session: known actions pass, unknown ones get 400', async () => {
    expect((await call('/api/v1/ios/IOS1/acquire')).statusCode).toBeLessThan(300);
    const ok = await call('/api/v1/ios/IOS1/ax-nav', { action: 'next', extra: 'x' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().description).toBe('FaceTime');
    expect(sent).toEqual([{ action: 'next' }]);
    const bad = await call('/api/v1/ios/IOS1/ax-nav', { action: 'rm -rf' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('invalid_action');
    expect(sent).toHaveLength(1);
  });
});
