import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { devices, devicePools, teams, users } from '../src/db/schema.js';

const PASSWORD = 'securePassword123';

/**
 * Teams, pools and users.
 *
 * These three tables stopped being mere labels the moment device visibility
 * started following from them: a team decides which pools a person sees, and a
 * pool which phones. A bug here doesn't end in an ugly screen but in someone
 * else's phone on your list, or cut-off access to hardware.
 */
describe('Admin routes', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let testerToken: string;
  let teamId: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  async function login(email: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: PASSWORD },
    });
    return JSON.parse(res.body).accessToken as string;
  }

  beforeEach(async () => {
    await resetDatabase();

    await createUser(
      { email: 'admin@example.com', name: 'Admin', password: PASSWORD },
      { role: 'admin' }
    );
    adminToken = await login('admin@example.com');

    await createUser(
      { email: 'tester@example.com', name: 'Tester', password: PASSWORD },
      { role: 'tester' }
    );
    testerToken = await login('tester@example.com');

    const [team] = await db.insert(teams).values({ name: 'Zespół A' }).returning();
    teamId = team.id;
  });

  const actAs = (token: string) => ({ authorization: `Bearer ${token}` });

  describe('users', () => {
    it('admin sees the list', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/users',
        headers: actAs(adminToken),
      });

      expect(res.statusCode).toBe(200);
      const list = JSON.parse(res.body).users as { email: string }[];
      expect(list.map((u) => u.email).sort()).toEqual([
        'admin@example.com',
        'tester@example.com',
      ]);
    });

    it('does not return password hashes', async () => {
      // The user list is available to roles without admin permissions, so it
      // must not carry anything it doesn't have to.
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/users',
        headers: actAs(adminToken),
      });

      expect(res.body).not.toContain('passwordHash');
      expect(res.body).not.toContain('$argon2');
    });

    it("tester cannot change someone else's role", async () => {
      const [target] = await db.select().from(users).where(eq(users.email, 'admin@example.com'));
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/v1/users/${target.id}`,
        headers: actAs(testerToken),
        payload: { role: 'tester' },
      });

      expect(res.statusCode).toBe(403);
    });

    it('admin changes role and team', async () => {
      const [target] = await db.select().from(users).where(eq(users.email, 'tester@example.com'));
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/v1/users/${target.id}`,
        headers: actAs(adminToken),
        payload: { role: 'team-lead', teamId },
      });

      expect(res.statusCode).toBe(200);
      const [updated] = await db.select().from(users).where(eq(users.id, target.id));
      expect(updated.role).toBe('team-lead');
      expect(updated.teamId).toBe(teamId);
    });

    it('rejects an unknown role', async () => {
      // A role outside the list would give an account either no permissions or
      // arbitrary ones, depending on where someone later uses it.
      const [target] = await db.select().from(users).where(eq(users.email, 'tester@example.com'));
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/v1/users/${target.id}`,
        headers: actAs(adminToken),
        payload: { role: 'wlasna-rola' },
      });

      expect(res.statusCode).toBe(400);
    });

    it('deactivation revokes access', async () => {
      // An account can't be deleted because the audit log holds it —
      // deactivation is the only path and must actually work.
      const [target] = await db.select().from(users).where(eq(users.email, 'tester@example.com'));
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/users/${target.id}`,
        headers: actAs(adminToken),
        payload: { isActive: false },
      });

      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'tester@example.com', password: PASSWORD },
      });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
    });
  });

  describe('teams', () => {
    it('tester cannot create a team', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/teams',
        headers: actAs(testerToken),
        payload: { name: 'Podszywka' },
      });
      expect(res.statusCode).toBe(403);
    });

    it('admin creates, renames and deletes a team', async () => {
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v1/teams',
        headers: actAs(adminToken),
        payload: { name: 'Zespół B', description: 'Testy korpo' },
      });
      expect(createRes.statusCode).toBe(201);
      const id = JSON.parse(createRes.body).team.id;

      const updateRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/teams/${id}`,
        headers: actAs(adminToken),
        payload: { name: 'Zespół B2' },
      });
      expect(JSON.parse(updateRes.body).team.name).toBe('Zespół B2');

      const deleteRes = await app.inject({
        method: 'DELETE',
        url: `/api/v1/teams/${id}`,
        headers: actAs(adminToken),
      });
      expect(deleteRes.statusCode).toBe(200);
    });

    it('requires a name', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/teams',
        headers: actAs(adminToken),
        payload: {},
      });
      expect(res.statusCode).toBe(400);
    });

    it('returns 404 for a nonexistent team', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/v1/teams/00000000-0000-0000-0000-000000000000',
        headers: actAs(adminToken),
        payload: { name: 'Widmo' },
      });
      expect(res.statusCode).toBe(404);
    });

    it('deleting a team detaches people and pools instead of deleting them', async () => {
      // The team disappears but accounts and hardware stay — otherwise
      // disbanding a team would wipe people's system access along with their history.
      const [pool] = await db
        .insert(devicePools)
        .values({ name: 'Pula zespołu', teamId })
        .returning();
      const [member] = await db.select().from(users).where(eq(users.email, 'tester@example.com'));
      await db.update(users).set({ teamId }).where(eq(users.id, member.id));

      await app.inject({
        method: 'DELETE',
        url: `/api/v1/teams/${teamId}`,
        headers: actAs(adminToken),
      });

      const [memberAfter] = await db.select().from(users).where(eq(users.id, member.id));
      const [poolAfter] = await db.select().from(devicePools).where(eq(devicePools.id, pool.id));
      expect(memberAfter.teamId).toBeNull();
      expect(poolAfter.teamId).toBeNull();
    });
  });

  describe('pools', () => {
    beforeEach(async () => {
      await db.insert(devices).values({
        serial: 'TEST123',
        platform: 'android',
        model: 'Pixel 7',
        status: 'online',
        poolId: await commonPoolId(),
      });
    });

    it('tester cannot create a pool', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/pools',
        headers: actAs(testerToken),
        payload: { name: 'Moja pula' },
      });
      expect(res.statusCode).toBe(403);
    });

    it('assigns a device to a pool', async () => {
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pools',
        headers: actAs(adminToken),
        payload: { name: 'Pula A', teamId },
      });
      const poolId = JSON.parse(createRes.body).pool.id;

      const assignRes = await app.inject({
        method: 'POST',
        url: `/api/v1/pools/${poolId}/devices`,
        headers: actAs(adminToken),
        payload: { serial: 'TEST123' },
      });

      expect(assignRes.statusCode).toBe(200);
      const [device] = await db.select().from(devices).where(eq(devices.serial, 'TEST123'));
      expect(device.poolId).toBe(poolId);
    });

    it('detaches a device from a pool', async () => {
      const [pool] = await db.insert(devicePools).values({ name: 'Pula B' }).returning();
      await db.update(devices).set({ poolId: pool.id }).where(eq(devices.serial, 'TEST123'));

      const res = await app.inject({
        method: 'DELETE',
        url: `/api/v1/pools/${pool.id}/devices/TEST123`,
        headers: actAs(adminToken),
      });

      expect(res.statusCode).toBe(200);
      const [device] = await db.select().from(devices).where(eq(devices.serial, 'TEST123'));
      expect(device.poolId).toBeNull();
    });

    it('deleting a pool frees its devices instead of deleting them', async () => {
      // The devices then go into quarantine: they stay, but nobody sees them
      // until an admin decides on a new assignment.
      const [pool] = await db.insert(devicePools).values({ name: 'Pula C' }).returning();
      await db.update(devices).set({ poolId: pool.id }).where(eq(devices.serial, 'TEST123'));

      const res = await app.inject({
        method: 'DELETE',
        url: `/api/v1/pools/${pool.id}`,
        headers: actAs(adminToken),
      });

      expect(res.statusCode).toBe(200);
      const [device] = await db.select().from(devices).where(eq(devices.serial, 'TEST123'));
      expect(device).toBeDefined();
      expect(device.poolId).toBeNull();
    });

    it('returns 404 when assigning an unknown device', async () => {
      const [pool] = await db.insert(devicePools).values({ name: 'Pula D' }).returning();
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/pools/${pool.id}/devices`,
        headers: actAs(adminToken),
        payload: { serial: 'NIE-MA-TAKIEGO' },
      });
      expect(res.statusCode).toBe(404);
    });
  });
});
