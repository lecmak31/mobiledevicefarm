import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { devices, devicePools, teams, users } from '../src/db/schema.js';

const PASSWORD = 'securePassword123';

/**
 * Device visibility.
 *
 * You see a device if it's in the common pool or in your team's pool. An admin
 * sees everything. Lack of access is reported as 404 so we don't reveal the
 * contents of someone else's cabinet.
 *
 * The last test matters most here: it enumerates the device routes from the
 * Fastify instance and checks each one. Code review can't replace it — a route
 * added half a year from now without the filter would be a hole nobody knew
 * about.
 */
describe('Device visibility', () => {
  let app: FastifyInstance;
  let otherToken: string;
  let ownToken: string;
  let adminToken: string;
  let noTeamToken: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  async function login(email: string) {
    await createUser({ email, name: email, password: PASSWORD });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: PASSWORD },
    });
    return JSON.parse(res.body).accessToken as string;
  }

  beforeEach(async () => {
    await resetDatabase();

    const [teamA] = await db.insert(teams).values({ name: 'Zespół A' }).returning();
    const [teamB] = await db.insert(teams).values({ name: 'Zespół B' }).returning();

    const [poolA] = await db
      .insert(devicePools)
      .values({ name: 'Pula A', teamId: teamA.id })
      .returning();
    const [poolB] = await db
      .insert(devicePools)
      .values({ name: 'Pula B', teamId: teamB.id })
      .returning();

    await db.insert(devices).values([
      { serial: 'WSPOLNY', platform: 'android', model: 'M', status: 'online', poolId: await commonPoolId() },
      { serial: 'ZESPOLU-A', platform: 'android', model: 'M', status: 'online', poolId: poolA.id },
      { serial: 'ZESPOLU-B', platform: 'android', model: 'M', status: 'online', poolId: poolB.id },
      { serial: 'NIEPRZYPISANY', platform: 'android', model: 'M', status: 'online' },
    ]);

    ownToken = await login('a@example.com');
    await db.update(users).set({ teamId: teamA.id }).where(eq(users.email, 'a@example.com'));
    ownToken = await login('a@example.com');

    otherToken = await login('b@example.com');
    await db.update(users).set({ teamId: teamB.id }).where(eq(users.email, 'b@example.com'));
    otherToken = await login('b@example.com');

    noTeamToken = await login('nikt@example.com');

    await login('admin@example.com');
    await db.update(users).set({ role: 'admin' }).where(eq(users.email, 'admin@example.com'));
    adminToken = await login('admin@example.com');
  });

  const list = async (token: string) => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/devices',
      headers: { authorization: `Bearer ${token}` },
    });
    return JSON.parse(res.body).devices.map((d: { serial: string }) => d.serial).sort();
  };

  it('a team member sees the common pool and their own', async () => {
    expect(await list(ownToken)).toEqual(['WSPOLNY', 'ZESPOLU-A']);
  });

  it("does not see another team's devices", async () => {
    expect(await list(otherToken)).toEqual(['WSPOLNY', 'ZESPOLU-B']);
  });

  it('a person without a team sees only the common pool', async () => {
    expect(await list(noTeamToken)).toEqual(['WSPOLNY']);
  });

  it('a freshly connected device is quarantined', async () => {
    // No pool assignment by itself means "we don't yet know whose it is". A
    // separate "pending" state isn't needed for that.
    for (const token of [ownToken, otherToken, noTeamToken]) {
      expect(await list(token)).not.toContain('NIEPRZYPISANY');
    }
  });

  it('an admin sees everything, with a marker', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/devices',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    const list = JSON.parse(res.body).devices as {
      serial: string;
      poolName: string | null;
      unassigned: boolean;
    }[];

    expect(list.map((d) => d.serial).sort()).toEqual([
      'NIEPRZYPISANY',
      'WSPOLNY',
      'ZESPOLU-A',
      'ZESPOLU-B',
    ]);

    const unassignedDevice = list.find((d) => d.serial === 'NIEPRZYPISANY')!;
    expect(unassignedDevice.unassigned).toBe(true);
    expect(unassignedDevice.poolName).toBeNull();

    const other = list.find((d) => d.serial === 'ZESPOLU-B')!;
    expect(other.unassigned).toBe(false);
    expect(other.poolName).toBe('Pula B');
  });

  it("booking another team's device is impossible", async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/bookings',
      headers: { authorization: `Bearer ${ownToken}` },
      payload: {
        serial: 'ZESPOLU-B',
        startsAt: new Date(Date.now() + 3_600_000).toISOString(),
        endsAt: new Date(Date.now() + 7_200_000).toISOString(),
      },
    });
    expect(res.statusCode).toBe(404);
  });

  it("every iOS route hides another team's phone, quarantined and Android devices", async () => {
    const [other] = await db.select().from(devices).where(eq(devices.serial, 'ZESPOLU-B'));
    await db.insert(devices).values([
      { serial: 'IOS-OBCY', platform: 'ios', status: 'online', poolId: other.poolId },
      { serial: 'IOS-KWARANTANNA', platform: 'ios', status: 'online' },
    ]);
    await app.ready();
    const spec = app.swagger() as { paths: Record<string, Record<string, unknown>> };
    const routes = Object.entries(spec.paths).filter(
      ([path]) => path.startsWith('/api/v1/ios/') && path.includes('{serial}')
    );
    expect(routes.length).toBeGreaterThan(10);

    // No rejected route may send a command or fetch data from the provider.
    const provider = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', { headers: { 'content-type': 'application/json' } })
    );
    try {
      for (const serial of ['IOS-OBCY', 'IOS-KWARANTANNA', 'WSPOLNY']) {
        for (const [path, operations] of routes) {
          for (const method of Object.keys(operations)) {
            if (method === 'parameters') continue;
            const url = path.replace('{serial}', serial).replace(/\{[^}]+\}/g, 'x');
            const res = await app.inject({
              method: method.toUpperCase() as 'GET',
              url,
              headers: { authorization: `Bearer ${ownToken}` },
              payload: ['get', 'delete', 'head'].includes(method) ? undefined : {},
            });
            expect(res.statusCode, `${method.toUpperCase()} ${url}`).toBe(404);
          }
        }
      }
      expect(provider).not.toHaveBeenCalled();
    } finally {
      provider.mockRestore();
    }
  });

  it("every device route answers 404 for another team's phone", async () => {
    // Enumerating test: takes routes from the OpenAPI document, which is built
    // from the routes actually registered. A hand-written list goes stale
    // silently — this one grows along with the app.
    await app.ready();
    const spec = app.swagger() as { paths: Record<string, Record<string, unknown>> };

    const routes = Object.entries(spec.paths).filter(
      ([path]) =>
        path.startsWith('/api/v1/devices/') && path.includes('{serial}')
    );

    expect(routes.length).toBeGreaterThan(10);

    const unguarded: string[] = [];

    for (const [path, operations] of routes) {
      const url = path.replace('{serial}', 'ZESPOLU-B').replace(/\{[^}]+\}/g, 'x');

      for (const method of Object.keys(operations)) {
        if (method === 'parameters') continue;

        const res = await app.inject({
          method: method.toUpperCase() as 'GET',
          url,
          headers: { authorization: `Bearer ${ownToken}` },
          payload: ['get', 'delete', 'head'].includes(method) ? undefined : {},
        });

        // Must not get through. 404 is the visibility guard's answer.
        if (res.statusCode !== 404) {
          unguarded.push(`${method.toUpperCase()} ${url} → ${res.statusCode}`);
        }
      }
    }

    expect(unguarded).toEqual([]);
  });
});
