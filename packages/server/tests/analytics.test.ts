import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { devices, deviceSessions, users } from '../src/db/schema.js';

const PASSWORD = 'securePassword123';

/**
 * Analytics.
 *
 * The numbers from these routes land on the dashboard — the first screen after
 * login. A mistake fails nothing loudly; someone just plans work on a false
 * basis, so it's worth checking they count what they promise and survive an
 * empty farm.
 */
describe('Analytics', () => {
  let app: FastifyInstance;
  let token: string;
  let userId: string;
  let deviceId: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();

    await createUser({ email: 'qa@example.com', name: 'QA', password: PASSWORD }, { role: 'admin' });
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'qa@example.com', password: PASSWORD },
    });
    token = JSON.parse(login.body).accessToken;

    const [u] = await db.select().from(users).where(eq(users.email, 'qa@example.com'));
    userId = u.id;

    const pool = await commonPoolId();
    const [d] = await db
      .insert(devices)
      .values([
        { serial: 'ONLINE1', platform: 'android', model: 'Pixel 7', status: 'online', poolId: pool },
        { serial: 'BUSY1', platform: 'android', model: 'Pixel 7', status: 'busy', poolId: pool },
        { serial: 'OFF1', platform: 'android', model: 'Galaxy', status: 'offline', poolId: pool },
      ])
      .returning();
    deviceId = d.id;
  });

  const callApi = (path: string) =>
    app.inject({
      method: 'GET',
      url: `/api/v1/analytics/${path}`,
      headers: { authorization: `Bearer ${token}` },
    });

  it('counts devices by state', async () => {
    const res = await callApi('live');
    expect(res.statusCode).toBe(200);

    const { devices: counts } = JSON.parse(res.body);
    expect(counts.total).toBe(3);
    expect(counts.online).toBe(1);
    expect(counts.busy).toBe(1);
    expect(counts.offline).toBe(1);
  });

  it('shows ongoing sessions together with the person', async () => {
    // Without a name "one session" says nothing — you can't tell who to ask
    // to release the phone.
    await db.insert(deviceSessions).values({
      deviceId,
      userId,
      status: 'active',
      usageType: 'manual',
      startedAt: new Date(),
      metadata: {},
    });

    const { activeSessions } = JSON.parse((await callApi('live')).body);
    expect(activeSessions).toHaveLength(1);
    expect(activeSessions[0].userName).toBe('QA');
  });

  it('summarizes finished sessions', async () => {
    const now = Date.now();
    await db.insert(deviceSessions).values([
      {
        deviceId, userId, status: 'ended', usageType: 'manual',
        startedAt: new Date(now - 3_600_000), endedAt: new Date(now - 1_800_000),
        durationSecs: 1800, metadata: {},
      },
      {
        deviceId, userId, status: 'ended', usageType: 'manual',
        startedAt: new Date(now - 7_200_000), endedAt: new Date(now - 5_400_000),
        durationSecs: 1800, metadata: {},
      },
    ]);

    const { summary } = JSON.parse((await callApi('sessions')).body);
    expect(summary.totalSessions).toBe(2);
    expect(summary.avgDurationSecs).toBe(1800);
  });

  it('reports median and p90 alongside the mean', async () => {
    // The average is inflated by a handful of long sessions; median and p90 show the spread.
    const now = Date.now();
    await db.insert(deviceSessions).values(
      [600, 1800, 3600].map((seconds, i) => ({
        deviceId, userId, status: 'ended' as const, usageType: 'manual',
        startedAt: new Date(now - (i + 1) * 3_600_000),
        endedAt: new Date(now - (i + 1) * 3_600_000 + seconds * 1000),
        durationSecs: seconds, metadata: {},
      }))
    );

    const { summary } = JSON.parse((await callApi('sessions')).body);
    expect(summary.avgDurationSecs).toBe(2000);
    expect(summary.medianDurationSecs).toBe(1800);
    expect(summary.p90DurationSecs).toBe(3240);
  });

  it('separates offline from unauthorized and counts SIM coverage', async () => {
    // A phone waiting for debugging consent has status 'offline' but
    // connection_state = 'unauthorized' — that's a different caretaker action,
    // so fleet health counts them separately.
    await db.update(devices)
      .set({ connectionState: 'unauthorized', batteryLevel: 50 })
      .where(eq(devices.serial, 'OFF1'));
    await db.update(devices)
      .set({ batteryLevel: 15, sim: { slots: [], hasCard: true } })
      .where(eq(devices.serial, 'ONLINE1'));
    await db.update(devices)
      .set({ batteryLevel: 80, sim: { slots: [], hasCard: false } })
      .where(eq(devices.serial, 'BUSY1'));

    const health = JSON.parse((await callApi('fleet-health')).body);

    expect(health.connection.online).toBe(1);
    expect(health.connection.busy).toBe(1);
    expect(health.connection.unauthorized).toBe(1);
    expect(health.connection.offline).toBe(0);

    // Coverage counted only over phones with a SIM reading (OFF1 has none).
    expect(health.sim.known).toBe(2);
    expect(health.sim.withSim).toBe(1);
    expect(health.sim.percent).toBe(50);

    // Watchlist ascending by battery — weakest first.
    expect(health.watchlist.map((d: { serial: string }) => d.serial)).toEqual([
      'ONLINE1', 'OFF1', 'BUSY1',
    ]);
  });

  it('groups the fleet by model and Android version', async () => {
    await db.update(devices).set({ osVersion: '14' }).where(eq(devices.serial, 'ONLINE1'));
    await db.update(devices).set({ osVersion: '14' }).where(eq(devices.serial, 'BUSY1'));
    await db.update(devices).set({ osVersion: '13' }).where(eq(devices.serial, 'OFF1'));

    const composition = JSON.parse((await callApi('fleet-composition')).body);

    // Pixel 7 × 2, Galaxy × 1 — most numerous first.
    expect(composition.byModel[0]).toEqual({ label: 'Pixel 7', count: 2 });
    expect(composition.byModel).toContainEqual({ label: 'Galaxy', count: 1 });

    const os = Object.fromEntries(
      composition.byOs.map((r: { label: string; count: number }) => [r.label, r.count])
    );
    expect(os['14']).toBe(2);
    expect(os['13']).toBe(1);
  });

  it('handles an empty farm', async () => {
    // A freshly stood-up farm has not a single session; the dashboard must
    // still render rather than crash on a divide-by-zero or an empty result.
    await db.delete(deviceSessions);

    for (const path of ['live', 'sessions', 'top-devices', 'top-users', 'utilization', 'fleet-health', 'fleet-composition']) {
      const res = await callApi(path);
      expect(res.statusCode, path).toBe(200);
      expect(() => JSON.parse(res.body), path).not.toThrow();
    }
  });

  it('returns the full set of fields the dashboard expects', async () => {
    // A missing field used to end not in an error but a blank screen — the
    // dashboard crashed reading a nested value.
    const sessions = JSON.parse((await callApi('sessions')).body);
    expect(sessions).toHaveProperty('summary.totalSessions');
    expect(sessions).toHaveProperty('perDay');

    const utilization = JSON.parse((await callApi('utilization')).body);
    expect(utilization).toHaveProperty('utilizationPercent');
    expect(utilization).toHaveProperty('unusedLast7Days');
  });

  it('limits the most-used list', async () => {
    const res = await callApi('top-devices?limit=1');
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).topDevices.length).toBeLessThanOrEqual(1);
  });

  it('rejects requests without a token', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/analytics/live' });
    expect(res.statusCode).toBe(401);
  });
});

/**
 * Analytics vs. device visibility.
 *
 * Visibility exists so a team doesn't see other people's hardware. Analytics
 * counts over the same table, so without the same filter the dashboard happily
 * prints serial numbers of phones that aren't on the list.
 */
describe('Analytics respects visibility', () => {
  let app: FastifyInstance;
  let otherToken: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();

    const { devicePools, teams } = await import('../src/db/schema.js');
    const [teamA] = await db.insert(teams).values({ name: 'A' }).returning();
    const [teamB] = await db.insert(teams).values({ name: 'B' }).returning();
    const [poolA] = await db
      .insert(devicePools)
      .values({ name: 'Pula A', teamId: teamA.id })
      .returning();

    await db.insert(devices).values([
      { serial: 'TAJNY-A', platform: 'android', model: 'Pixel', status: 'online', poolId: poolA.id },
      { serial: 'WSPOLNY', platform: 'android', model: 'Pixel', status: 'online', poolId: await commonPoolId() },
    ]);

    await createUser(
      { email: 'obcy@example.com', name: 'Obcy', password: PASSWORD },
      { role: 'tester', teamId: teamB.id }
    );
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'obcy@example.com', password: PASSWORD },
    });
    otherToken = JSON.parse(login.body).accessToken;
  });

  it('does not count devices outside the scope', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/analytics/live',
      headers: { authorization: `Bearer ${otherToken}` },
    });

    expect(JSON.parse(res.body).devices.total).toBe(1);
  });

  it("does not list serial numbers of another team's phones", async () => {
    const [device] = await db.select().from(devices).where(eq(devices.serial, 'TAJNY-A'));
    const [user] = await db.select().from(users).where(eq(users.email, 'obcy@example.com'));
    await db.insert(deviceSessions).values({
      deviceId: device.id,
      userId: user.id,
      status: 'ended',
      usageType: 'manual',
      startedAt: new Date(Date.now() - 3_600_000),
      endedAt: new Date(),
      durationSecs: 3600,
      metadata: {},
    });

    for (const path of ['top-devices', 'utilization']) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/analytics/${path}`,
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(res.body, path).not.toContain('TAJNY-A');
    }
  });

  it("does not count another team's sessions in the summary", async () => {
    // The summary and the per-person ranking describe work on devices someone
    // can't see — that reveals who's working on what in another team.
    const [device] = await db.select().from(devices).where(eq(devices.serial, 'TAJNY-A'));
    const [user] = await db.select().from(users).where(eq(users.email, 'obcy@example.com'));
    await db.insert(deviceSessions).values({
      deviceId: device.id,
      userId: user.id,
      status: 'ended',
      usageType: 'manual',
      startedAt: new Date(Date.now() - 3_600_000),
      endedAt: new Date(),
      durationSecs: 3600,
      metadata: {},
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/analytics/sessions',
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect(JSON.parse(res.body).summary.totalSessions).toBe(0);
  });
});
