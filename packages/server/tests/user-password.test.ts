import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users } from '../src/db/schema.js';

const PASSWORD = 'HasloTestowe2026Dobre';
// An admin-set password is subject to the strong policy (min 12 + blocklist).
const NEW_PASSWORD = 'NoweHaslo2026Dobre';

/**
 * Setting a password as an administrator.
 *
 * The farm can't send mail, so there's no "forgot password" recovery. Without
 * this route the only way out was deleting the account and registering again —
 * which also loses the role and team assignment.
 */
describe('Password set by an admin', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let accountId: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  const login = async (login: string, password: string) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login, password } });

  beforeEach(async () => {
    await resetDatabase();
    await createUser({ email: 'admin@example.com', name: 'admin', password: PASSWORD });
    await db.update(users).set({ role: 'admin' }).where(eq(users.email, 'admin@example.com'));
    adminToken = JSON.parse((await login('admin@example.com', PASSWORD)).body).accessToken;

    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: { email: 'anna@example.com', name: 'anna', password: 'StareHaslo2026Dobre' },
    });
    const [account] = await db.select().from(users).where(eq(users.email, 'anna@example.com'));
    accountId = account.id;
  });

  const setPassword = (id: string, password: string, token = adminToken) =>
    app.inject({
      method: 'POST',
      url: `/api/v1/users/${id}/password`,
      headers: { authorization: `Bearer ${token}` },
      payload: { password },
    });

  it('allows logging in with the new password, but no longer with the old one', async () => {
    expect((await setPassword(accountId, NEW_PASSWORD)).statusCode).toBe(200);

    expect((await login('anna', NEW_PASSWORD)).statusCode).toBe(200);
    expect((await login('anna', 'StareHaslo2026Dobre')).statusCode).toBe(401);
  });

  it('forces a change at the next login', async () => {
    // A password set by someone else is known at least to that someone — the
    // same principle behind an admin creating an account.
    await setPassword(accountId, NEW_PASSWORD);
    const [updated] = await db.select().from(users).where(eq(users.id, accountId));
    expect(updated.mustChangePassword).toBe(true);
  });

  it('does not change your own password this way', async () => {
    // The change-password screen, which asks for the old one, is for that.
    // Otherwise a hijacked admin session could change the admin's password
    // without knowing the previous one.
    const [me] = await db.select().from(users).where(eq(users.email, 'admin@example.com'));
    expect((await setPassword(me.id, 'coKolwiek8')).statusCode).toBe(400);
  });

  it('keeps the same length limit as the rest of the farm', async () => {
    // An admin-set password = the same strong policy as a self-change
    // (min 12 + blocklist). Short and obvious ones are rejected, strong passes.
    expect((await setPassword(accountId, 'krotkie8')).statusCode).toBe(400);
    expect((await setPassword(accountId, 'password123')).statusCode).toBe(400);
    expect((await setPassword(accountId, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('does not let someone without permissions set a password', async () => {
    const token = JSON.parse((await login('anna', 'StareHaslo2026Dobre')).body).accessToken;
    expect((await setPassword(accountId, 'noweHaslo8', token)).statusCode).toBe(403);
  });

  it('does not set a password for a deleted account', async () => {
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${accountId}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect((await setPassword(accountId, NEW_PASSWORD)).statusCode).toBe(404);
  });
});
