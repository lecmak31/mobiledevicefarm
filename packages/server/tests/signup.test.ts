import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users } from '../src/db/schema.js';

/**
 * Self-registration.
 *
 * The farm makes sense when someone gets a URL, comes in and uses it. Waiting
 * for an admin to create the account is an unjustified cost here — the farm
 * sits on the local network and behind a certificate.
 *
 * A self-created account differs from an admin-created one in two ways: the
 * registrant sets the password, so there's nothing to force on first login,
 * and they don't choose the role.
 */
describe('Self-service account registration', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  const register = (data: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/signup', payload: data });

  const login = (data: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: data });

  const ACCOUNT = { email: 'anna@example.com', name: 'anna', password: 'MojeHaslo2026Dobre' };

  it('creates an account without a token and without an admin', async () => {
    const res = await register(ACCOUNT);
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).user.email).toBe(ACCOUNT.email);
  });

  it('does not force a password change, since the registrant set it themselves', async () => {
    await register(ACCOUNT);
    const [user] = await db.select().from(users).where(eq(users.email, ACCOUNT.email));
    expect(user.mustChangePassword).toBe(false);
    expect(user.role).toBe('tester');
  });

  it('allows logging in with the name or the address', async () => {
    await register(ACCOUNT);
    // The user doesn't have to remember what they registered with.
    expect((await login({ login: 'anna', password: ACCOUNT.password })).statusCode).toBe(200);
    expect(
      (await login({ login: ACCOUNT.email, password: ACCOUNT.password })).statusCode
    ).toBe(200);
  });

  it('older clients still log in with the `email` field', async () => {
    // The route predates registration and scripts and tests call it — breaking
    // them along the way would be a change nobody asked for.
    await register(ACCOUNT);
    expect(
      (await login({ email: ACCOUNT.email, password: ACCOUNT.password })).statusCode
    ).toBe(200);
  });

  it('denies login with a wrong password', async () => {
    await register(ACCOUNT);
    expect((await login({ login: 'anna', password: 'zupelnieInne' })).statusCode).toBe(401);
  });

  it('ensures the address and name are free - and says which one is taken', async () => {
    await register(ACCOUNT);

    const sameEmail = await register({ ...ACCOUNT, name: 'ania' });
    expect(sameEmail.statusCode).toBe(409);
    expect(JSON.parse(sameEmail.body).error).toMatch(/email/i);

    const sameName = await register({ ...ACCOUNT, email: 'inna@example.com' });
    expect(sameName.statusCode).toBe(409);
    expect(JSON.parse(sameName.body).error).toMatch(/nazwa/i);
  });

  // Same policy as admin-set passwords: signup is open by default and an account
  // means control over real phones.
  it('requires a password like everywhere else: at least 12 characters and not on the common list', async () => {
    const short = await register({ ...ACCOUNT, password: 'osiemzn8' });
    expect(short.statusCode).toBe(400);
    expect(JSON.parse(short.body)).toMatchObject({ code: 'password_too_short', params: { minLength: 12 } });
    expect((await register({ ...ACCOUNT, password: '123456789012' })).statusCode).toBe(400);
    expect((await register({ ...ACCOUNT, password: 'MojeHaslo2026Dobre' })).statusCode).toBe(201);
  });

  it('refuses when an admin has closed registration', async () => {
    // The check has to live in the route, not in hiding the link: this route
    // can be called directly, with one command, without any browser.
    await createUser({ email: 'admin@example.com', name: 'admin', password: 'HasloTestowe2026Dobre' });
    await db.update(users).set({ role: 'admin' }).where(eq(users.email, 'admin@example.com'));
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { login: 'admin@example.com', password: 'HasloTestowe2026Dobre' },
    });
    const token = JSON.parse(loginRes.body).accessToken;

    await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: { 'auth.signup.enabled': false },
    });

    const res = await register(ACCOUNT);
    expect(res.statusCode).toBe(403);

    // The login screen learns about this the same way it asks for the version.
    const info = JSON.parse((await app.inject({ method: 'GET', url: '/api/v1/public/info' })).body);
    expect(info.signupOpen).toBe(false);
  });

  it('registration is open by default', async () => {
    const info = JSON.parse((await app.inject({ method: 'GET', url: '/api/v1/public/info' })).body);
    expect(info.signupOpen).toBe(true);
  });

  it('does not accept a name that cannot be typed at login', async () => {
    // The name is used for login, so spaces and decorative characters make it
    // a riddle — especially from a phone keyboard.
    expect((await register({ ...ACCOUNT, name: 'anna kowalska' })).statusCode).toBe(400);
    expect((await register({ ...ACCOUNT, name: 'anna@dom' })).statusCode).toBe(400);
    expect((await register({ ...ACCOUNT, name: 'a' })).statusCode).toBe(400);
  });
});
