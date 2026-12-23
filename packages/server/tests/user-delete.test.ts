import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users } from '../src/db/schema.js';

const PASSWORD = 'HasloTestowe2026Dobre';

/**
 * Deleting accounts.
 *
 * Differs from deactivation in the one thing that matters: it FREES the email
 * and name, so the same person can create a new account. Deactivation leaves
 * them taken, because the account is meant to come back.
 *
 * We don't delete the row — device sessions and the audit log point to it, and
 * deleting them along with the account would erase the answer to "who held this
 * phone last week".
 */
describe('Account deletion', () => {
  let app: FastifyInstance;
  let adminToken: string;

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
      payload: { login: email, password: PASSWORD },
    });
    return JSON.parse(res.body).accessToken as string;
  }

  beforeEach(async () => {
    await resetDatabase();
    await createUser({ email: 'admin@example.com', name: 'admin', password: PASSWORD });
    await db.update(users).set({ role: 'admin' }).where(eq(users.email, 'admin@example.com'));
    adminToken = await login('admin@example.com');
  });

  const remove = (id: string, token = adminToken) =>
    app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${id}`,
      headers: { authorization: `Bearer ${token}` },
    });

  const list = () =>
    app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: { authorization: `Bearer ${adminToken}` },
    });

  const register = (data: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/signup', payload: data });

  it('frees the address and name, so the account can be created again', async () => {
    // This is the whole difference from deactivation and the reason it exists.
    await register({ email: 'anna@example.com', name: 'anna', password: 'MojeHaslo2026Dobre' });
    const [account] = await db.select().from(users).where(eq(users.email, 'anna@example.com'));

    expect((await remove(account.id)).statusCode).toBe(200);

    const again = await register({
      email: 'anna@example.com',
      name: 'anna',
      password: 'InneHaslo2026Dobre',
    });
    expect(again.statusCode).toBe(201);
  });

  it('disappears from the account list', async () => {
    await register({ email: 'anna@example.com', name: 'anna', password: 'MojeHaslo2026Dobre' });
    const [account] = await db.select().from(users).where(eq(users.email, 'anna@example.com'));
    await remove(account.id);

    const names = JSON.parse((await list()).body).users.map((u: { name: string }) => u.name);
    expect(names).not.toContain('anna');
    expect(names).toContain('admin');
  });

  it('keeps the row in the database so history has something to refer to', async () => {
    await register({ email: 'anna@example.com', name: 'anna', password: 'MojeHaslo2026Dobre' });
    const [account] = await db.select().from(users).where(eq(users.email, 'anna@example.com'));
    await remove(account.id);

    const [afterDelete] = await db.select().from(users).where(eq(users.id, account.id));
    expect(afterDelete).toBeDefined();
    expect(afterDelete.deletedAt).not.toBeNull();
    // The password is gone: the account must be unrecoverable, not just hidden.
    expect(afterDelete.passwordHash).toBeNull();
    expect(afterDelete.isActive).toBe(false);
  });

  it('does not allow deleting your own account', async () => {
    // An admin deleting themselves would leave the farm with nobody who can
    // change anything.
    const [me] = await db.select().from(users).where(eq(users.email, 'admin@example.com'));
    const res = await remove(me.id);
    expect(res.statusCode).toBe(400);
  });

  it('does not delete an account that holds a device', async () => {
    // Phone cleanup happens on session release — deleting the account would
    // leave the device busy and holding someone else's data.
    await register({ email: 'anna@example.com', name: 'anna', password: 'MojeHaslo2026Dobre' });
    const [account] = await db.select().from(users).where(eq(users.email, 'anna@example.com'));

    const { deviceSessions, devices } = await import('../src/db/schema.js');
    const [device] = await db
      .insert(devices)
      .values({ serial: 'SERIAL-TEST', platform: 'android', status: 'busy', providerId: 'p1' })
      .returning();
    await db.insert(deviceSessions).values({
      deviceId: device.id,
      userId: account.id,
      status: 'active',
      startedAt: new Date(),
    });

    const res = await remove(account.id);
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).error).toMatch(/urządzenie/i);
  });

  it('does not let someone without permissions delete accounts', async () => {
    await createUser({ email: 'tester@example.com', name: 'tester', password: PASSWORD });
    const [target] = await db.select().from(users).where(eq(users.email, 'tester@example.com'));
    const token = await login('tester@example.com');

    expect((await remove(target.id, token)).statusCode).toBe(403);
  });
});
