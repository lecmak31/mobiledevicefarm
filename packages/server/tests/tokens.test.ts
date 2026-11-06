import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users, accessTokens } from '../src/db/schema.js';

const PASSWORD = 'HasloTestowe2026Dobre';

/**
 * API tokens — the entry point for automation.
 *
 * Token verification had been in the code for a long time, but there was no way
 * to obtain a token at all, so the farm couldn't be used from CI.
 */
describe('Tokeny API', () => {
  let app: FastifyInstance;
  let session: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();

    await createUser({ email: 'ci@example.com', name: 'CI', password: PASSWORD });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'ci@example.com', password: PASSWORD },
    });
    session = JSON.parse(res.body).accessToken;
  });

  const issue = (body: Record<string, unknown> = {}, token = session) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/user/tokens',
      headers: { authorization: `Bearer ${token}` },
      payload: { title: 'CI', ...body },
    });

  const list = (token = session) =>
    app.inject({
      method: 'GET',
      url: '/api/v1/user/tokens',
      headers: { authorization: `Bearer ${token}` },
    });

  describe('wydawanie', () => {
    it('zwraca sekret z rozpoznawalnym prefiksem', async () => {
      const res = await issue({ title: 'regresja nocna' });
      expect(res.statusCode).toBe(201);
      expect(JSON.parse(res.body).token).toMatch(/^mdf_[A-Za-z0-9_-]{40,}$/);
    });

    it('zapisuje w bazie wyłącznie skrót, nie sekret', async () => {
      // Being able to view a token later would mean a DB leak is a leak of
      // every token.
      const { token } = JSON.parse((await issue()).body);
      const [row] = await db.select().from(accessTokens);

      expect(row.tokenHash).not.toBe(token);
      expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('nie pokazuje sekretu na liście', async () => {
      await issue();
      const [entry] = JSON.parse((await list()).body).tokens;

      expect(Object.keys(entry)).toEqual([
        'id',
        'title',
        'lastUsedAt',
        'expiresAt',
        'createdAt',
      ]);
    });

    it('wymaga tytułu', async () => {
      // A token with no name can't be identified during a review, so there's
      // no way to deliberately revoke it.
      expect((await issue({ title: '   ' })).statusCode).toBe(400);
    });

    it.each([0, -5, 400, 1.5])('odrzuca nieprawidłowy czas życia: %s', async (days) => {
      expect((await issue({ expiresInDays: days })).statusCode).toBe(400);
    });

    it('nadaje domyślny termin wygaśnięcia', async () => {
      // A non-expiring secret in CI config is a secret forever.
      const { expiresAt } = JSON.parse((await issue()).body);
      expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
    });
  });

  describe('używanie', () => {
    it('uwierzytelnia żądania jak sesja', async () => {
      const { token } = JSON.parse((await issue()).body);

      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/devices',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
    });

    it('odnotowuje ostatnie użycie', async () => {
      const { token } = JSON.parse((await issue()).body);
      await app.inject({
        method: 'GET',
        url: '/api/v1/devices',
        headers: { authorization: `Bearer ${token}` },
      });

      const [row] = await db.select().from(accessTokens);
      expect(row.lastUsedAt).not.toBeNull();
    });

    it('odrzuca token po terminie wygaśnięcia', async () => {
      const { token, id } = JSON.parse((await issue()).body);
      await db
        .update(accessTokens)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(accessTokens.id, id));

      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/devices',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(401);
    });

    it('przestaje działać po dezaktywacji konta', async () => {
      const { token } = JSON.parse((await issue()).body);
      await db.update(users).set({ isActive: false });

      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/devices',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(401);
    });

    it('respektuje wymuszoną zmianę hasła', async () => {
      // Without this, an account locked in the UI would keep working through a
      // previously issued token — i.e. the lock could be bypassed.
      const { token } = JSON.parse((await issue()).body);
      await db.update(users).set({ mustChangePassword: true });

      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/devices',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(403);
      expect(JSON.parse(res.body).code).toBe('password_change_required');
    });
  });

  describe('ograniczenia tokenu', () => {
    it('nie pozwala tokenowi wydać kolejnego tokenu', async () => {
      // Otherwise a stolen secret could mint itself lasting access, independent
      // of the original and not revocable by taking the original away.
      const { token } = JSON.parse((await issue()).body);
      const res = await issue({ title: 'z tokenu' }, token);

      expect(res.statusCode).toBe(403);
      expect(JSON.parse(res.body).code).toBe('session_required');
    });

    it('nie pozwala tokenowi odwołać istniejącego tokenu', async () => {
      const { token, id } = JSON.parse((await issue()).body);

      const res = await app.inject({
        method: 'DELETE',
        url: `/api/v1/user/tokens/${id}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(403);
    });

    it('nie pozwala tokenowi obejrzeć listy tokenów', async () => {
      const { token } = JSON.parse((await issue()).body);
      expect((await list(token)).statusCode).toBe(403);
    });
  });

  describe('odwoływanie', () => {
    it('unieważnia token natychmiast', async () => {
      const { token, id } = JSON.parse((await issue()).body);

      await app.inject({
        method: 'DELETE',
        url: `/api/v1/user/tokens/${id}`,
        headers: { authorization: `Bearer ${session}` },
      });

      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/devices',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(401);
    });

    it('nie pozwala odwołać cudzego tokenu', async () => {
      const { id } = JSON.parse((await issue()).body);

      await createUser({ email: 'inny@example.com', name: 'Inny', password: PASSWORD });
      const other = JSON.parse(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/auth/login',
            payload: { email: 'inny@example.com', password: PASSWORD },
          })
        ).body
      ).accessToken;

      const res = await app.inject({
        method: 'DELETE',
        url: `/api/v1/user/tokens/${id}`,
        headers: { authorization: `Bearer ${other}` },
      });
      expect(res.statusCode).toBe(404);
    });

    it('pokazuje tylko własne tokeny', async () => {
      await issue({ title: 'moj' });

      await createUser({ email: 'inny@example.com', name: 'Inny', password: PASSWORD });
      const other = JSON.parse(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/auth/login',
            payload: { email: 'inny@example.com', password: PASSWORD },
          })
        ).body
      ).accessToken;

      expect(JSON.parse((await list(other)).body).tokens).toHaveLength(0);
    });
  });
});
