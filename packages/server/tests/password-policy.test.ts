import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users, devices } from '../src/db/schema.js';
import { seedAdminUser } from '../src/db/seed.js';
import { checkAdminPassword } from '@mdf/shared';

const STRONG = 'ZupelnieWlasneHaslo2026';

describe('Admin password policy', () => {
  it.each([
    ['empty', ''],
    ['too short', 'Krotkie12'],
    ['obvious', 'admin123456'],
    ['obvious in a different letter case', 'Password123'],
  ])('rejects password: %s', (_label, pw) => {
    expect(checkAdminPassword(pw)).not.toBeNull();
  });

  it('accepts a strong password', () => {
    expect(checkAdminPassword(STRONG)).toBeNull();
  });
});

describe('Admin account creation', () => {
  // We pass the password explicitly rather than relying on the environment —
  // otherwise the test result would depend on whether the runner has a .env file.
  beforeEach(async () => {
    await resetDatabase();
  });

  it('refuses to create the account with an empty password', async () => {
    // Silently allowing it would mean an admin account with a password known to
    // anyone who's seen .env.example — and this account has ADB access to the phones.
    await expect(seedAdminUser('')).rejects.toThrow(/Nie można założyć konta/);
    expect(await db.select().from(users)).toHaveLength(0);
  });

  it('does not touch a database that already has users', async () => {
    await db.insert(users).values({
      email: 'ktos@example.com',
      name: 'Ktoś',
      passwordHash: 'x',
      role: 'tester',
    });

    // No exception despite the empty password: the seed doesn't run at all.
    await expect(seedAdminUser('')).resolves.toBeUndefined();
  });
});

describe('Forced password change', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();

    await createUser({ email: 'adm@example.com', name: 'Adm', password: STRONG });
    // Simulate an account seeded on first startup.
    await db
      .update(users)
      .set({ mustChangePassword: true, role: 'super-admin' })
      .where(eq(users.email, 'adm@example.com'));

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'adm@example.com', password: STRONG },
    });
    token = JSON.parse(res.body).accessToken;

    await db.insert(devices).values({
      poolId: await commonPoolId(),
      poolId: await commonPoolId(),
      serial: 'TEST123',
      platform: 'android',
      status: 'online',
      streamUrl: 'ws://localhost:7400',
    });
  });

  const withAuth = (method: any, url: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload ? { payload } : {}),
    });

  it('returns the flag on login', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'adm@example.com', password: STRONG },
    });
    expect(JSON.parse(res.body).user.mustChangePassword).toBe(true);
  });

  it.each([
    ['the device list', 'GET', '/api/v1/devices'],
    ['device acquire', 'POST', '/api/v1/devices/TEST123/control'],
    ['the user list', 'GET', '/api/v1/users'],
    ['bookings', 'GET', '/api/v1/bookings'],
  ])('blocks %s', async (_label, method, url) => {
    const res = await withAuth(method, url);
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).code).toBe('password_change_required');
  });

  it('lets /me through so the UI can show the password change screen', async () => {
    const res = await withAuth('GET', '/api/v1/auth/me');
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).user.mustChangePassword).toBe(true);
  });

  it('rejects the change with a wrong current password', async () => {
    const res = await withAuth('POST', '/api/v1/auth/change-password', {
      currentPassword: 'nieprawidlowe123',
      newPassword: 'NoweMocneHaslo2026',
    });
    expect(res.statusCode).toBe(401);
  });

  it('rejects a new password that breaks the policy', async () => {
    const res = await withAuth('POST', '/api/v1/auth/change-password', {
      currentPassword: STRONG,
      newPassword: 'admin123456',
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects a new password identical to the current one', async () => {
    const res = await withAuth('POST', '/api/v1/auth/change-password', {
      currentPassword: STRONG,
      newPassword: STRONG,
    });
    expect(res.statusCode).toBe(400);
  });

  it('lifts the lock and issues a token without the flag', async () => {
    const res = await withAuth('POST', '/api/v1/auth/change-password', {
      currentPassword: STRONG,
      newPassword: 'NoweMocneHaslo2026',
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.user.mustChangePassword).toBe(false);

    // Key point: the old token would still carry the flag, so without a fresh
    // token the user would change the password and still be locked out.
    const after = await app.inject({
      method: 'GET',
      url: '/api/v1/devices',
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    expect(after.statusCode).toBe(200);
  });

  it('allows logging in with the new password without the lock', async () => {
    await withAuth('POST', '/api/v1/auth/change-password', {
      currentPassword: STRONG,
      newPassword: 'NoweMocneHaslo2026',
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'adm@example.com', password: 'NoweMocneHaslo2026' },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).user.mustChangePassword).toBe(false);
  });
});
