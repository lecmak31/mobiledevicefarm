import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { devices } from '../src/db/schema.js';
import { setSetting } from '../src/services/settings.service.js';

const PASSWORD = 'securePassword123';

/**
 * Farm settings that change what the device routes do: the SMS reader (privacy —
 * off means the route refuses, not just that the tab is hidden) and the screen
 * recording limit (decided by the server, so a hand-made request can't exceed it).
 */
describe('Settings that take effect on device routes', () => {
  let app: FastifyInstance;
  let token: string;
  let userId: string;
  let bodies: Record<string, any>;
  let calls: string[];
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
    userId = (await createUser({ email: 'qa@example.com', name: 'qa', password: PASSWORD }, { role: 'tester' })).id;
    token = JSON.parse(
      (await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login: 'qa@example.com', password: PASSWORD } })).body
    ).accessToken;
    await db.insert(devices).values({
      poolId: await commonPoolId(),
      serial: 'TEST123',
      platform: 'android',
      model: 'Pixel 7',
      status: 'online',
      streamUrl: 'ws://localhost:7400',
    });
    calls = [];
    bodies = {};
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (typeof init?.body === 'string') bodies[url.split('/').slice(-2).join('/')] = JSON.parse(init.body);
      if (url.endsWith('/packages')) return Response.json({ packages: [] });
      if (url.includes('/sms')) return Response.json({ messages: [{ from: '+48100', body: 'kod 1234' }] });
      if (url.endsWith('/record/start')) return Response.json({ started: true });
      if (url.endsWith('/cleanup')) return Response.json({ report: { uninstalled: [], failed: [] } });
      return Response.json({});
    }) as typeof fetch;
    // Control routes need a held session.
    expect((await call('POST', '/api/v1/devices/TEST123/control')).statusCode).toBe(201);
  });

  const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });

  it('SMS reader (disabled by default): the route refuses and does not query the phone', async () => {
    const res = await call('GET', '/api/v1/devices/TEST123/sms');
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('feature_disabled');
    expect(calls.some((u) => u.includes('/sms'))).toBe(false);
  });

  it('SMS reader enabled: returns messages from the phone', async () => {
    await setSetting('sms.reader.enabled', true, userId);
    const res = await call('GET', '/api/v1/devices/TEST123/sms');
    expect(res.statusCode).toBe(200);
    expect(res.json().messages).toHaveLength(1);
  });

  it('screen recording: limit from farm settings (default 3 min)', async () => {
    expect((await call('POST', '/api/v1/devices/TEST123/record/start', {})).statusCode).toBe(200);
    expect(bodies['record/start']).toMatchObject({ maxDuration: 180 });
  });

  it('screen recording: the browser cannot raise the limit, only the setting changes it', async () => {
    await setSetting('recording.maxMinutes', 10, userId);
    await call('POST', '/api/v1/devices/TEST123/record/start', { maxDuration: 99_999 });
    expect(bodies['record/start']).toMatchObject({ maxDuration: 600 });
  });

  it('post-session cleanup: passes on exceptions from settings (keepRunning, keepInstalled)', async () => {
    await setSetting('cleanup.keepRunning', ['com.example.vpn'], userId);
    await setSetting('cleanup.keepInstalled', ['com.example.mdm', 'com.example.vpn'], userId);
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/devices/TEST123/control', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(200);
    expect(bodies['TEST123/cleanup']).toMatchObject({
      keepRunning: ['com.example.vpn'],
      keepInstalled: ['com.example.mdm', 'com.example.vpn'],
    });
  });
});
