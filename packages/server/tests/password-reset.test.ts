import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users } from '../src/db/schema.js';

/**
 * Password reset with a one-time code at login (no mail).
 *
 * An admin generates a code, hands it over out of band, and the user enters it
 * at login and sets a new password. We test what's sensitive: single use,
 * resistance to login enumeration, and the strong policy for the new password.
 */
const PASSWORD = 'HasloAdmina2026Mocne';
const NEW_PASSWORD = 'NoweHaslo2026Mocne';

describe('Password reset with a one-time code', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let olaId: string;

  beforeAll(async () => { app = await buildApp(); });
  afterAll(async () => { await app.close(); });

  const login = (login: string, password: string) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login, password } });

  const generateCode = async (id: string): Promise<string> => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${id}/reset-code`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    return JSON.parse(res.body).code as string;
  };

  const reset = (login: string, code: string, newPassword: string) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/reset-password', payload: { login, code, newPassword } });

  beforeEach(async () => {
    await resetDatabase();
    await createUser({ email: 'admin@example.com', name: 'admin', password: PASSWORD });
    await db.update(users).set({ role: 'admin' }).where(eq(users.email, 'admin@example.com'));
    adminToken = JSON.parse((await login('admin@example.com', PASSWORD)).body).accessToken;
    await createUser({ email: 'ola@example.com', name: 'ola', password: 'startoweHaslo' });
    const [k] = await db.select().from(users).where(eq(users.email, 'ola@example.com'));
    olaId = k.id;
  });

  it('a code from an admin allows setting a new password; the old one stops working', async () => {
    const code = await generateCode(olaId);
    expect((await reset('ola', code, NEW_PASSWORD)).statusCode).toBe(200);
    expect((await login('ola', NEW_PASSWORD)).statusCode).toBe(200);
    expect((await login('ola', 'startoweHaslo')).statusCode).toBe(401);
  });

  it('the code is single-use - a second reset with the same code is rejected', async () => {
    const code = await generateCode(olaId);
    expect((await reset('ola', code, NEW_PASSWORD)).statusCode).toBe(200);
    expect((await reset('ola', code, 'InneHaslo2026Mocne')).statusCode).toBe(400);
  });

  it('does not reveal whether the login exists - a wrong code and an unknown login give the same error', async () => {
    const wrongCode = await reset('ola', 'deadbeefdeadbeef', NEW_PASSWORD);
    const unknown = await reset('nieistnieje', 'deadbeefdeadbeef', NEW_PASSWORD);
    expect(wrongCode.statusCode).toBe(400);
    expect(unknown.statusCode).toBe(400);
    expect(JSON.parse(wrongCode.body).error).toBe(JSON.parse(unknown.body).error);
  });

  it('the new password must meet the strong policy', async () => {
    const code = await generateCode(olaId);
    expect((await reset('ola', code, 'krotkie8')).statusCode).toBe(400); // < 12
    expect((await reset('ola', code, 'password123')).statusCode).toBe(400); // oczywiste
  });

  it('generating a code requires admin permissions', async () => {
    const olaToken = JSON.parse((await login('ola', 'startoweHaslo')).body).accessToken;
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${olaId}/reset-code`,
      headers: { authorization: `Bearer ${olaToken}` },
    });
    expect(res.statusCode).toBe(403);
  });
});
