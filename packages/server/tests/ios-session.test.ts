import { beforeAll, afterAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { db } from '../src/db/client.js';
import { devices, deviceSessions, deviceBookings, sessionArtifacts } from '../src/db/schema.js';
import { createUser } from './helpers/users.js';
import { commonPoolId, resetDatabase } from './helpers/db.js';
import { setSetting } from '../src/services/settings.service.js';
import { expireIdleSessions } from '../src/services/session-timeout.service.js';
import { runBookingScheduler } from '../src/services/booking.service.js';
import { env } from '../src/config/env.js';

describe('iOS sessions and cleanup exceptions', () => {
  let app: FastifyInstance;
  let token: string;
  let otherToken: string;
  let adminToken: string;
  let userId: string;
  let apps: string[];
  let calls: { url: string; body?: { bundle?: string; voiceOver?: boolean } }[];
  let failApps: boolean;
  let voiceOver: boolean;
  let failVoiceOver: boolean;
  let loseVoiceOverResponse: boolean;
  const realFetch = globalThis.fetch;
  const realCleanup = env.DEVICE_CLEANUP_ENABLED;
  beforeAll(async () => { app = await buildApp(); });
  afterAll(async () => { await app.close(); });
  afterEach(() => { globalThis.fetch = realFetch; env.DEVICE_CLEANUP_ENABLED = realCleanup; });
  beforeEach(async () => {
    await resetDatabase();
    env.DEVICE_CLEANUP_ENABLED = true;
    const login = async (email: string, role: 'tester' | 'admin' = 'tester') => {
      const user = await createUser({ email, name: email, password: 'securePassword123' }, { role });
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password: 'securePassword123' } });
      return { user, token: res.json().accessToken as string };
    };
    const first = await login('first@example.com');
    userId = first.user.id;
    token = first.token;
    otherToken = (await login('other@example.com')).token;
    adminToken = (await login('admin@example.com', 'admin')).token;
    await db.insert(devices).values({ serial: 'IOS1', platform: 'ios', status: 'online', poolId: await commonPoolId() });
    apps = ['pl.baseline'];
    calls = [];
    failApps = false;
    voiceOver = false;
    failVoiceOver = false;
    loseVoiceOverResponse = false;
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, body });
      if (url.endsWith('/accessibility')) {
        if (failVoiceOver) return Response.json({ error: 'offline' }, { status: 502 });
        const changed = body && body.voiceOver !== voiceOver;
        if (body) voiceOver = body.voiceOver;
        if (body && loseVoiceOverResponse) throw new Error('lost response');
        return Response.json({ voiceOver, changed: Boolean(changed) });
      }
      if (url.endsWith('/apps')) return failApps ? new Response('error', { status: 502 }) : Response.json({ apps: apps.map(bundle => ({ bundle })) });
      return Response.json({ ok: true });
    }) as typeof fetch;
  });
  const acquire = (auth = token) => app.inject({ method: 'POST', url: '/api/v1/ios/IOS1/acquire', headers: { authorization: `Bearer ${auth}` } });
  const release = (sessionId: string, auth = token) => app.inject({ method: 'POST', url: '/api/v1/ios/IOS1/release', headers: { authorization: `Bearer ${auth}` }, payload: { sessionId } });
  const removed = () => calls.filter(c => c.url.endsWith('/uninstall')).map(c => c.body?.bundle);
  const accessibility = (state: unknown, auth = token) => app.inject({ method: 'POST', url: '/api/v1/ios/IOS1/accessibility', headers: { authorization: `Bearer ${auth}` }, payload: state });

  it("reading needs no session, but changing needs your own; someone else's session stays untouched", async () => {
    const read = await app.inject({ method: 'GET', url: '/api/v1/ios/IOS1/accessibility', headers: { authorization: `Bearer ${token}` } });
    expect(read.json()).toMatchObject({ voiceOver: false });
    expect((await accessibility({ voiceOver: true })).statusCode).toBe(403);
    await acquire();
    expect((await accessibility({ voiceOver: true }, otherToken)).statusCode).toBe(403);
    expect(voiceOver).toBe(false);
    expect(calls.filter(c => c.body && c.url.endsWith('/accessibility'))).toHaveLength(0);
  });

  it.each([{ voiceOver: 'true' }, { voiceOver: 1 }, {}, { voiceOver: true, zoom: true }])('rejects an invalid change: %j', async body => {
    await acquire();
    expect((await accessibility(body)).statusCode).toBe(400);
    expect(calls.some(c => c.url.endsWith('/accessibility'))).toBe(false);
  });

  it.each([false, true])('on release restores the %s state from before the first change and keeps the other metadata', async initial => {
    voiceOver = initial;
    const id = (await acquire()).json().sessionId;
    expect((await accessibility({ voiceOver: !initial })).statusCode).toBe(200);
    await accessibility({ voiceOver: initial });
    await accessibility({ voiceOver: !initial });
    let [session] = await db.select().from(deviceSessions);
    expect(session.metadata?.iosAccessibilityBaseline).toEqual({ voiceOver: initial });
    expect(session.metadata?.appBaseline).toEqual(['pl.baseline']);
    await release(id);
    expect(voiceOver).toBe(initial);
    [session] = await db.select().from(deviceSessions);
    expect(session.metadata?.restoredAccessibility).toEqual(['voiceOver']);
  });

  it('without a valid read saves no fake snapshot and does not change the phone', async () => {
    await acquire();
    failVoiceOver = true;
    expect((await accessibility({ voiceOver: true })).statusCode).toBe(502);
    expect((await db.select().from(deviceSessions))[0].metadata?.iosAccessibilityBaseline).toBeUndefined();
    expect(calls.some(c => c.url.endsWith('/accessibility') && c.body)).toBe(false);
  });

  it('a response lost after the change keeps the snapshot and allows restoring it', async () => {
    const id = (await acquire()).json().sessionId;
    loseVoiceOverResponse = true;
    expect((await accessibility({ voiceOver: true })).statusCode).toBe(502);
    expect(voiceOver).toBe(true);
    expect((await db.select().from(deviceSessions))[0].metadata?.iosAccessibilityBaseline).toEqual({ voiceOver: false });
    loseVoiceOverResponse = false;
    await release(id);
    expect(voiceOver).toBe(false);
  });

  it('with cleanup disabled keeps the setting; without changes in the session does not touch VoiceOver', async () => {
    let id = (await acquire()).json().sessionId;
    voiceOver = true;
    await release(id);
    expect(voiceOver).toBe(true);
    expect(calls.some(c => c.url.endsWith('/accessibility'))).toBe(false);
    id = (await acquire()).json().sessionId;
    await accessibility({ voiceOver: false });
    env.DEVICE_CLEANUP_ENABLED = false;
    await release(id);
    expect(voiceOver).toBe(false);
  });

  it('expiry and admin release also restore VoiceOver', async () => {
    let id = (await acquire()).json().sessionId;
    await accessibility({ voiceOver: true });
    await db.update(deviceSessions).set({ lastActivityAt: new Date(Date.now() - 60 * 60_000) }).where(eq(deviceSessions.id, id));
    await expireIdleSessions(30);
    expect(voiceOver).toBe(false);
    id = (await acquire()).json().sessionId;
    await accessibility({ voiceOver: true }, adminToken);
    const forced = await app.inject({ method: 'DELETE', url: '/api/v1/devices/IOS1/control', headers: { authorization: `Bearer ${adminToken}` } });
    expect(forced.statusCode).toBe(200);
    expect(voiceOver).toBe(false);
    expect((await db.select().from(deviceSessions).where(eq(deviceSessions.id, id)))[0].status).toBe('ended');
  });

  it('a restore failure does not block releasing the phone', async () => {
    const id = (await acquire()).json().sessionId;
    await accessibility({ voiceOver: true });
    failVoiceOver = true;
    expect((await release(id)).statusCode).toBe(200);
    expect((await db.select().from(deviceSessions))[0].status).toBe('ended');
  });

  it('concurrent entries by the same person return one session and keep the snapshot', async () => {
    const responses = await Promise.all([acquire(), acquire(), acquire()]);
    expect(responses.map(r => r.statusCode)).toEqual([200, 200, 200]);
    expect(new Set(responses.map(r => r.json().sessionId)).size).toBe(1);
    apps.push('pl.new');
    await acquire();
    const sessions = await db.select().from(deviceSessions);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].metadata?.appBaseline).toEqual(['pl.baseline']);
    expect(calls.filter(c => c.url.endsWith('/apps'))).toHaveLength(1);
  });

  it('concurrent entry by two people gives one success and a real conflict', async () => {
    const responses = await Promise.all([acquire(), acquire(otherToken)]);
    expect(responses.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(responses.find(r => r.statusCode === 409)?.json().code).toBe('in_use');
    expect(await db.select().from(deviceSessions)).toHaveLength(1);
  });

  it("an admin does not get someone else's session, and someone else's release does not end it", async () => {
    const sessionId = (await acquire()).json().sessionId;
    expect((await acquire(adminToken)).statusCode).toBe(409);
    expect((await release(sessionId, otherToken)).statusCode).toBe(200);
    expect((await db.select().from(deviceSessions))[0].status).toBe('active');
    expect(calls.some(c => c.url.endsWith('/record/abort'))).toBe(false);
  });

  it('a late or repeated release neither ends a new session nor cleans up again', async () => {
    const old = (await acquire()).json().sessionId;
    await Promise.all([release(old), release(old)]);
    expect(calls.filter(c => c.url.endsWith('/record/abort'))).toHaveLength(1);
    const current = (await acquire()).json().sessionId;
    expect(current).not.toBe(old);
    calls = [];
    await release(old);
    expect(calls).toHaveLength(0);
    expect((await db.select().from(deviceSessions).where(eq(deviceSessions.id, current)))[0].status).toBe('active');
  });

  it('respects keepInstalled, the snapshot and runner protection, regardless of keepRunning', async () => {
    const id = (await acquire()).json().sessionId;
    await setSetting('cleanup.keepInstalled', ['pl.keep'], userId);
    await setSetting('cleanup.keepRunning', ['pl.running'], userId);
    apps = ['pl.baseline', 'pl.keep', 'pl.running', 'pl.remove', 'pl.wda.xctrunner'];
    expect((await release(id)).statusCode).toBe(200);
    expect(removed()).toEqual(['pl.running', 'pl.remove']);
  });

  it('does not uninstall without a valid snapshot and lets the device be returned despite a failure', async () => {
    failApps = true;
    const id = (await acquire()).json().sessionId;
    failApps = false;
    apps = ['pl.existing'];
    globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
    expect((await release(id)).statusCode).toBe(200);
    expect(removed()).toEqual([]);
    expect((await db.select().from(deviceSessions))[0].status).toBe('ended');
  });

  it('with cleanup disabled neither reads the list nor uninstalls', async () => {
    env.DEVICE_CLEANUP_ENABLED = false;
    const id = (await acquire()).json().sessionId;
    apps = ['pl.remove'];
    await release(id);
    expect(calls.some(c => c.url.endsWith('/apps'))).toBe(false);
    expect(removed()).toEqual([]);
  });

  it('expiry and admin release apply the same iOS policy', async () => {
    await setSetting('cleanup.keepInstalled', ['pl.keep'], userId);
    let id = (await acquire()).json().sessionId;
    apps = ['pl.baseline', 'pl.keep', 'pl.remove', 'pl.wda.xctrunner'];
    await db.update(deviceSessions).set({ lastActivityAt: new Date(Date.now() - 60 * 60_000) }).where(eq(deviceSessions.id, id));
    expect(await expireIdleSessions(30)).toBe(1);
    expect(removed()).toEqual(['pl.remove']);
    expect(calls.some(c => c.url.endsWith('/cleanup'))).toBe(false); // iOS doesn't use the Android /cleanup batch
    expect(calls.some(c => c.url.endsWith('/stream/disconnect'))).toBe(true); // iOS cuts the preview on release (parity)
    apps = ['pl.baseline'];
    id = (await acquire()).json().sessionId;
    apps = ['pl.baseline', 'pl.keep', 'pl.remove'];
    calls = [];
    const forced = await app.inject({ method: 'DELETE', url: '/api/v1/devices/IOS1/control', headers: { authorization: `Bearer ${adminToken}` } });
    expect(forced.statusCode).toBe(200);
    expect(removed()).toEqual(['pl.remove']);
    expect((await db.select().from(deviceSessions).where(eq(deviceSessions.id, id)))[0].status).toBe('ended');
  });
  it('acquiring via a booking keeps the uninstall exceptions', async () => {
    const id = (await acquire()).json().sessionId;
    await accessibility({ voiceOver: true });
    const [session] = await db.select().from(deviceSessions).where(eq(deviceSessions.id, id));
    const second = await createUser({ email: 'other@example.com', name: 'Other', password: 'securePassword123' });
    await setSetting('cleanup.keepInstalled', ['pl.keep'], userId);
    const now = new Date();
    await db.insert(deviceBookings).values({ deviceId: session.deviceId, userId: second.id,
      startsAt: new Date(now.getTime() - 1000), endsAt: new Date(now.getTime() + 60_000), status: 'scheduled',
    });
    apps = ['pl.baseline', 'pl.keep', 'pl.remove'];
    expect((await runBookingScheduler(now)).preempted).toHaveLength(1);
    expect(removed()).toEqual(['pl.remove']);
    expect(voiceOver).toBe(false);
    expect((await db.select().from(deviceSessions))[0].status).toBe('preempted');
  });

  it('release saves the action artifact without blocking the transaction', async () => {
    await setSetting('artifacts.actions.enabled', true, userId);
    const id = (await acquire()).json().sessionId;
    const originalStub = globalThis.fetch;
    globalThis.fetch = (async (input, init) => String(input).endsWith('/recording/stop')
      ? Response.json({ result: { sizeBytes: 100, eventCount: 2 } })
      : originalStub(input, init)) as typeof fetch;
    expect((await release(id)).statusCode).toBe(200);
    expect((await db.select().from(sessionArtifacts))[0]).toMatchObject({ sessionId: id, kind: 'actions', lineCount: 2 });
  });

  it.each([
    [new DOMException('timeout', 'TimeoutError'), 504, 'info_timeout'],
    [new Error('connection refused'), 502, 'info_unavailable'],
  ])('an info error leaves no hanging request: %s', async (error, status, code) => {
    globalThis.fetch = (async (_input, init) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      throw error;
    }) as typeof fetch;
    const response = await app.inject({ method: 'GET', url: '/api/v1/ios/IOS1/info', headers: { authorization: `Bearer ${token}` } });
    expect(response.statusCode).toBe(status);
    expect(response.json().code).toBe(code);
  });

});
