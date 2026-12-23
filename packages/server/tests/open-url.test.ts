import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { devices } from '../src/db/schema.js';

const PASSWORD = 'securePassword123';

/** "Open URL in browser": the server normalizes and checks before the phone sees it. */
describe('Opening a URL on the phone', () => {
  let app: FastifyInstance;
  let token: string;
  let sent: unknown[];
  let providerAnswer: () => Response;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    globalThis.fetch = realFetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  beforeEach(async () => {
    await resetDatabase();
    await createUser({ email: 'qa@example.com', name: 'qa', password: PASSWORD }, { role: 'tester' });
    token = JSON.parse(
      (await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login: 'qa@example.com', password: PASSWORD } })).body
    ).accessToken;
    await db.insert(devices).values({
      poolId: await commonPoolId(), serial: 'TEST123', platform: 'android', model: 'Pixel 7', status: 'online', streamUrl: 'ws://localhost:7400',
    });
    sent = [];
    providerAnswer = () => Response.json({ message: 'URL opened' });
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/open-url')) {
        sent.push(JSON.parse(String(init?.body)));
        return providerAnswer();
      }
      if (url.endsWith('/packages')) return Response.json({ packages: [] });
      return Response.json({});
    }) as typeof fetch;
    expect((await open('/api/v1/devices/TEST123/control')).statusCode).toBe(201);
  });

  const open = (url: string, payload?: object) =>
    app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload });

  it('prepends https:// and trims spaces before the URL reaches the phone', async () => {
    expect((await open('/api/v1/devices/TEST123/open-url', { url: '  example.com/a?b=1  ' })).statusCode).toBe(200);
    expect(sent).toEqual([{ url: 'https://example.com/a?b=1' }]);
  });

  it('an app link goes through unchanged', async () => {
    await open('/api/v1/devices/TEST123/open-url', { url: 'myapp://screen/42' });
    expect(sent).toEqual([{ url: 'myapp://screen/42' }]);
  });

  it.each([
    ['javascript:alert(1)', 'url_scheme_blocked'],
    ['file:///data/data', 'url_scheme_blocked'],
    ['exa mple.com', 'invalid_url'],
    ['', 'invalid_url'],
  ])('rejects %j (%s) and does not query the phone', async (url, code) => {
    const res = await open('/api/v1/devices/TEST123/open-url', { url });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe(code);
    expect(sent).toEqual([]);
  });

  describe('iPhone', () => {
    let iosSent: unknown[];
    beforeEach(async () => {
      await db.insert(devices).values({ poolId: await commonPoolId(), serial: 'IOS1', platform: 'ios', status: 'online' });
      iosSent = [];
      const androidFetch = globalThis.fetch;
      globalThis.fetch = (async (input: any, init?: RequestInit) => {
        if (String(input).endsWith('/devices/IOS1/openurl')) {
          iosSent.push(JSON.parse(String(init?.body)));
          return Response.json({ ok: true });
        }
        if (String(input).includes('/devices/IOS1/')) return Response.json({ ok: true, apps: [] });
        return androidFetch(input, init);
      }) as typeof fetch;
    });

    it('without your own session the URL does not reach the phone', async () => {
      expect((await open('/api/v1/ios/IOS1/openurl', { url: 'example.com' })).statusCode).toBe(403);
      expect(iosSent).toEqual([]);
    });

    it('same normalization as on Android, and javascript: is blocked', async () => {
      expect((await open('/api/v1/ios/IOS1/acquire')).statusCode).toBeLessThan(300);
      expect((await open('/api/v1/ios/IOS1/openurl', { url: ' example.com ' })).statusCode).toBe(200);
      expect(iosSent).toEqual([{ url: 'https://example.com' }]);
      const blocked = await open('/api/v1/ios/IOS1/openurl', { url: 'javascript:alert(1)' });
      expect(blocked.statusCode).toBe(400);
      expect(blocked.json().code).toBe('url_scheme_blocked');
      expect((await open('/api/v1/ios/IOS1/openurl', {})).json().code).toBe('invalid_url');
      expect(iosSent).toHaveLength(1);
    });
  });

  it('reports that nothing on the phone can open the URL', async () => {
    providerAnswer = () => Response.json({ error: 'Error: Activity not started, unable to resolve Intent', code: 'url_not_handled' }, { status: 422 });
    const res = await open('/api/v1/devices/TEST123/open-url', { url: 'myapp://x' });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('url_not_handled');
  });
});
