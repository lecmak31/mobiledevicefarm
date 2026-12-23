import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users } from '../src/db/schema.js';

const PASSWORD = 'HasloTestowe2026Dobre';
const NEW_PASSWORD = 'NoweHaslo2026Dobre';

/**
 * `user:manage` belongs to the admin role, so without an extra check an admin could
 * take over a super-admin (set its password, issue a reset code), remove one, or
 * simply promote itself. Only a super-admin may touch a super-admin or grant the role.
 */
describe('Super-admin account protection', () => {
  let app: FastifyInstance;
  let adminId: string;
  let superId: string;
  let testerId: string;
  let adminToken: string;
  let superToken: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  const login = async (login: string) =>
    JSON.parse((await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login, password: PASSWORD } })).body)
      .accessToken as string;

  const call = (token: string, method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });

  beforeEach(async () => {
    await resetDatabase();
    adminId = (await createUser({ email: 'admin@example.com', name: 'admin', password: PASSWORD }, { role: 'admin' })).id;
    superId = (await createUser({ email: 'root@example.com', name: 'root', password: PASSWORD }, { role: 'super-admin' })).id;
    testerId = (await createUser({ email: 'tester@example.com', name: 'tester', password: PASSWORD }, { role: 'tester' })).id;
    // createUser may not set the role on an existing row; make it explicit.
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, adminId));
    await db.update(users).set({ role: 'super-admin' }).where(eq(users.id, superId));
    adminToken = await login('admin@example.com');
    superToken = await login('root@example.com');
  });

  const roleOf = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0];

  it('an admin cannot take over a super-admin account (password, reset code)', async () => {
    const pass = await call(adminToken, 'POST', `/api/v1/users/${superId}/password`, { password: NEW_PASSWORD });
    expect(pass.statusCode).toBe(403);
    expect(JSON.parse(pass.body).code).toBe('super_admin_protected');

    const code = await call(adminToken, 'POST', `/api/v1/users/${superId}/reset-code`);
    expect(code.statusCode).toBe(403);
  });

  it('an admin cannot deactivate, demote or delete a super-admin', async () => {
    expect((await call(adminToken, 'PATCH', `/api/v1/users/${superId}`, { isActive: false })).statusCode).toBe(403);
    expect((await call(adminToken, 'PATCH', `/api/v1/users/${superId}`, { role: 'viewer' })).statusCode).toBe(403);
    expect((await call(adminToken, 'DELETE', `/api/v1/users/${superId}`)).statusCode).toBe(403);

    const after = await roleOf(superId);
    expect(after.role).toBe('super-admin');
    expect(after.isActive).toBe(true);
    expect(after.deletedAt).toBeNull();
  });

  it('an admin cannot grant the super-admin role - not to themselves, others, or a new account', async () => {
    const self = await call(adminToken, 'PATCH', `/api/v1/users/${adminId}`, { role: 'super-admin' });
    expect(self.statusCode).toBe(403);
    expect(JSON.parse(self.body).code).toBe('role_not_allowed');
    expect((await call(adminToken, 'PATCH', `/api/v1/users/${testerId}`, { role: 'super-admin' })).statusCode).toBe(403);
    expect((await roleOf(adminId)).role).toBe('admin');
    expect((await roleOf(testerId)).role).toBe('tester');

    const created = await call(adminToken, 'POST', '/api/v1/auth/register', {
      email: 'new@example.com', name: 'nowy', password: NEW_PASSWORD, role: 'super-admin',
    });
    expect(created.statusCode).toBe(403);
    expect((await db.select().from(users).where(eq(users.email, 'new@example.com'))).length).toBe(0);
  });

  it('an admin still manages regular accounts', async () => {
    expect((await call(adminToken, 'PATCH', `/api/v1/users/${testerId}`, { role: 'team-lead' })).statusCode).toBe(200);
    expect((await call(adminToken, 'POST', `/api/v1/users/${testerId}/password`, { password: NEW_PASSWORD })).statusCode).toBe(200);
  });

  it('a super-admin can manage super-admins and grant the role', async () => {
    expect((await call(superToken, 'PATCH', `/api/v1/users/${adminId}`, { role: 'super-admin' })).statusCode).toBe(200);
    expect((await call(superToken, 'PATCH', `/api/v1/users/${adminId}`, { role: 'admin' })).statusCode).toBe(200);
    expect((await call(superToken, 'POST', `/api/v1/users/${adminId}/password`, { password: NEW_PASSWORD })).statusCode).toBe(200);
  });
});
