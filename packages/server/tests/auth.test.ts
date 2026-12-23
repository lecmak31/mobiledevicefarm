import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { db } from '../src/db/client.js';
import { resetDatabase } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users, devices, deviceSessions, auditLogs } from '../src/db/schema.js';
import { sql } from 'drizzle-orm';

describe('Auth Routes (integration)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  let adminToken: string;

  beforeEach(async () => {
    await resetDatabase();

    // Creating accounts requires admin permission, so every registration test
    // starts from an account that has it.
    await createUser(
      { email: 'admin@example.com', name: 'Admin', password: 'securePassword123' },
      { role: 'admin' }
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'admin@example.com', password: 'securePassword123' },
    });
    adminToken = JSON.parse(res.body).accessToken;
  });

  describe('POST /api/v1/auth/register', () => {
    it('registers a new user', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          email: 'test@example.com',
          name: 'Test User',
          password: 'securePassword123',
        },
      });

      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);
      expect(body.user.email).toBe('test@example.com');
      // With no role given, the lowest one applies. Elevating permissions
      // should be a deliberate decision, not the result of omitting a field.
      expect(body.user.role).toBe('viewer');
    });

    it('rejects account creation without logging in', async () => {
      // This is the heart of the change: the route used to be open, so anyone
      // on the network created an account and grabbed any phone the same minute.
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: {
          email: 'obcy@example.com',
          name: 'Obcy',
          password: 'securePassword123',
        },
      });

      expect(res.statusCode).toBe(401);
    });

    it('rejects account creation by a regular user', async () => {
      await createUser(
        { email: 'zwykly@example.com', name: 'Zwykły', password: 'securePassword123' },
        { role: 'tester' }
      );
      const login = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'zwykly@example.com', password: 'securePassword123' },
      });
      const token = JSON.parse(login.body).accessToken;

      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          email: 'kolejny@example.com',
          name: 'Kolejny',
          password: 'securePassword123',
        },
      });

      expect(res.statusCode).toBe(403);
    });

    it('admin assigns a role and forces a password change', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          email: 'nowy@example.com',
          name: 'Nowy',
          password: 'securePassword123',
          role: 'tester',
        },
      });

      expect(res.statusCode).toBe(201);
      expect(JSON.parse(res.body).user.role).toBe('tester');

      // A password set by someone else is known to at least that person, so the
      // account is created with a forced change on first login.
      const login = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'nowy@example.com', password: 'securePassword123' },
      });
      expect(JSON.parse(login.body).user.mustChangePassword).toBe(true);
    });

    it('rejects an unknown role', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          email: 'dziwny@example.com',
          name: 'Dziwny',
          password: 'securePassword123',
          role: 'wlasna-rola',
        },
      });

      expect(res.statusCode).toBe(400);
    });

    it('rejects duplicate email', async () => {
      // Register first
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          email: 'dup@example.com',
          name: 'User 1',
          password: 'securePassword123',
        },
      });

      // Try duplicate
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          email: 'dup@example.com',
          name: 'User 2',
          password: 'securePassword456',
        },
      });

      expect(res.statusCode).toBe(409);
      const body = JSON.parse(res.body);
      expect(body.code).toBe('email_taken');
      // Older clients still read the sentence.
      expect(body.error).toBe('User with this email already exists');
    });

    it('rejects a duplicate account name with a translatable code', async () => {
      const register = (email: string) =>
        app.inject({
          method: 'POST',
          url: '/api/v1/auth/register',
          headers: { authorization: `Bearer ${adminToken}` },
          payload: { email, name: 'Duplikat', password: 'securePassword123' },
        });
      expect((await register('first@example.com')).statusCode).toBe(201);

      const res = await register('second@example.com');
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body)).toMatchObject({
        code: 'name_taken',
        error: 'Ta nazwa jest już zajęta',
      });
    });

    it('rejects an unknown role with a code', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { email: 'role@example.com', name: 'Role', password: 'securePassword123', role: 'nope' },
      });
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).code).toBe('unknown_role');
    });

    it('rejects weak password', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          email: 'weak@example.com',
          name: 'Weak User',
          password: 'short',
        },
      });

      expect(res.statusCode).toBe(400);
    });
  });

  describe('POST /api/v1/auth/login', () => {
    beforeEach(async () => {
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          email: 'login@example.com',
          name: 'Login User',
          password: 'securePassword123',
        },
      });
    });

    it('returns JWT on valid credentials', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'login@example.com',
          password: 'securePassword123',
        },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.accessToken).toBeDefined();
      expect(body.user.email).toBe('login@example.com');

      // Check refresh token cookie is set
      const setCookieHeader = res.headers['set-cookie'];
      expect(setCookieHeader).toBeDefined();
      const cookieStr = Array.isArray(setCookieHeader)
        ? setCookieHeader.join('; ')
        : String(setCookieHeader);
      expect(cookieStr).toContain('mdf_refresh_token');
      expect(cookieStr).toContain('HttpOnly');
    });

    it('rejects wrong password', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'login@example.com',
          password: 'wrongPassword123',
        },
      });

      expect(res.statusCode).toBe(401);
    });

    it('logs failed login in audit', async () => {
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'login@example.com',
          password: 'wrongPassword123',
        },
      });

      const logs = await db
        .select()
        .from(auditLogs)
        .where(sql`${auditLogs.action} = 'user.login.failed'`);

      expect(logs.length).toBe(1);
      expect(logs[0].userEmail).toBe('login@example.com');
    });
  });

  describe('GET /api/v1/auth/me', () => {
    it('returns user info with valid token', async () => {
      // Register + login
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          email: 'me@example.com',
          name: 'Me User',
          password: 'securePassword123',
        },
      });

      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'me@example.com',
          password: 'securePassword123',
        },
      });

      const { accessToken } = JSON.parse(loginRes.body);

      const meRes = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { authorization: `Bearer ${accessToken}` },
      });

      expect(meRes.statusCode).toBe(200);
      const body = JSON.parse(meRes.body);
      expect(body.user.email).toBe('me@example.com');
    });

    it('rejects request without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
      });

      expect(res.statusCode).toBe(401);
    });
  });

  describe('RBAC', () => {
    it('allows tester to view devices', async () => {
      // We create the account via the service: the route sets a temporary
      // password and forces a change on first login, so a token from such an
      // account would get 403 on everything except changing the password.
      await createUser(
        { email: 'tester@example.com', name: 'Tester', password: 'securePassword123' },
        { role: 'tester' }
      );

      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'tester@example.com',
          password: 'securePassword123',
        },
      });

      const { accessToken } = JSON.parse(loginRes.body);

      const devRes = await app.inject({
        method: 'GET',
        url: '/api/v1/devices',
        headers: { authorization: `Bearer ${accessToken}` },
      });

      expect(devRes.statusCode).toBe(200);
    });

    it('denies viewer from managing users', async () => {
      // Register user, then change role to viewer directly in DB
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          email: 'viewer@example.com',
          name: 'Viewer',
          password: 'securePassword123',
        },
      });

      // Change role to viewer in DB
      await db
        .update(users)
        .set({ role: 'viewer' })
        .where(sql`${users.email} = 'viewer@example.com'`);

      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'viewer@example.com',
          password: 'securePassword123',
        },
      });

      const { accessToken } = JSON.parse(loginRes.body);

      // Try to list users (requires user:view)
      const usersRes = await app.inject({
        method: 'GET',
        url: '/api/v1/users',
        headers: { authorization: `Bearer ${accessToken}` },
      });

      expect(usersRes.statusCode).toBe(403);
    });
  });

  /**
   * A disabled account and address enumeration.
   *
   * The `isActive` check ran BEFORE password verification, so anyone could
   * supply anything and tell from the 403 that such an address exists on the
   * farm. The staff roster is information in itself.
   */
  it('a disabled account does not reveal itself on a wrong password', async () => {
    await createUser({
      email: 'wylaczony@example.com',
      name: 'Wyłączony',
      password: 'securePassword123',
    }, { isActive: false });

    const wrongPassword = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'wylaczony@example.com', password: 'zupelnieInneHaslo999' },
    });
    const nonexistent = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'nie-ma-takiego@example.com', password: 'zupelnieInneHaslo999' },
    });

    expect(wrongPassword.statusCode).toBe(nonexistent.statusCode);
    expect(wrongPassword.body).toBe(nonexistent.body);
  });

  it('a disabled account with the correct password gets a specific reason', async () => {
    // Someone who knows the password should learn the problem is the account,
    // not the password — otherwise they'll reset it over and over.
    await createUser({
      email: 'wylaczony2@example.com',
      name: 'Wyłączony',
      password: 'securePassword123',
    }, { isActive: false });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'wylaczony2@example.com', password: 'securePassword123' },
    });

    expect(res.statusCode).toBe(403);
  });

});
