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

describe('Polityka hasła administratora', () => {
  it.each([
    ['puste', ''],
    ['za krótkie', 'Krotkie12'],
    ['oczywiste', 'admin123456'],
    ['oczywiste innym rozmiarem liter', 'Password123'],
  ])('odrzuca hasło %s', (_label, pw) => {
    expect(checkAdminPassword(pw)).not.toBeNull();
  });

  it('przepuszcza mocne hasło', () => {
    expect(checkAdminPassword(STRONG)).toBeNull();
  });
});

describe('Zakładanie konta administratora', () => {
  // We pass the password explicitly rather than relying on the environment —
  // otherwise the test result would depend on whether the runner has a .env file.
  beforeEach(async () => {
    await resetDatabase();
  });

  it('odmawia założenia konta przy pustym haśle', async () => {
    // Silently allowing it would mean an admin account with a password known to
    // anyone who's seen .env.example — and this account has ADB access to the phones.
    await expect(seedAdminUser('')).rejects.toThrow(/Nie można założyć konta/);
    expect(await db.select().from(users)).toHaveLength(0);
  });

  it('nie rusza bazy, w której są już użytkownicy', async () => {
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

describe('Wymuszona zmiana hasła', () => {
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

  it('zwraca flagę przy logowaniu', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'adm@example.com', password: STRONG },
    });
    expect(JSON.parse(res.body).user.mustChangePassword).toBe(true);
  });

  it.each([
    ['listę urządzeń', 'GET', '/api/v1/devices'],
    ['przejęcie urządzenia', 'POST', '/api/v1/devices/TEST123/control'],
    ['listę użytkowników', 'GET', '/api/v1/users'],
    ['rezerwacje', 'GET', '/api/v1/bookings'],
  ])('blokuje %s', async (_label, method, url) => {
    const res = await withAuth(method, url);
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).code).toBe('password_change_required');
  });

  it('przepuszcza /me, żeby interfejs mógł pokazać ekran zmiany hasła', async () => {
    const res = await withAuth('GET', '/api/v1/auth/me');
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).user.mustChangePassword).toBe(true);
  });

  it('odrzuca zmianę przy błędnym obecnym haśle', async () => {
    const res = await withAuth('POST', '/api/v1/auth/change-password', {
      currentPassword: 'nieprawidlowe123',
      newPassword: 'NoweMocneHaslo2026',
    });
    expect(res.statusCode).toBe(401);
  });

  it('odrzuca nowe hasło łamiące politykę', async () => {
    const res = await withAuth('POST', '/api/v1/auth/change-password', {
      currentPassword: STRONG,
      newPassword: 'admin123456',
    });
    expect(res.statusCode).toBe(400);
  });

  it('odrzuca nowe hasło identyczne z obecnym', async () => {
    const res = await withAuth('POST', '/api/v1/auth/change-password', {
      currentPassword: STRONG,
      newPassword: STRONG,
    });
    expect(res.statusCode).toBe(400);
  });

  it('zdejmuje blokadę i wydaje token bez flagi', async () => {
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

  it('pozwala zalogować się nowym hasłem bez blokady', async () => {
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
