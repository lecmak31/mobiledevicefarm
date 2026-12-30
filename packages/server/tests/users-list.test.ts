import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { db } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { resetDatabase } from './helpers/db.js';
import { createUser } from './helpers/users.js';

const PASSWORD = 'securePassword123';

/**
 * The admin's user list. It used to stop at 100 accounts, so anyone past the
 * first hundred could neither be seen nor found by the page's search.
 */
describe('User list beyond 100 accounts', () => {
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
    await createUser({ email: 'admin@example.com', name: 'Admin', password: PASSWORD }, { role: 'admin' });
    token = JSON.parse(
      (await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { login: 'admin@example.com', password: PASSWORD },
      })).body
    ).accessToken;
    // Bulk insert: 130 testers named user-000 … user-129, plus one with a % in the name.
    await db.insert(users).values([
      ...Array.from({ length: 130 }, (_, i) => {
        const n = String(i).padStart(3, '0');
        return { email: `user-${n}@example.com`, name: `user-${n}`, passwordHash: 'x', role: 'tester' };
      }),
      { email: 'percent@example.com', name: 'Sale 100% off', passwordHash: 'x', role: 'tester' },
    ]);
  });

  const list = async (query = '') => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/users${query}`,
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: res.statusCode, body: res.json() };
  };

  it('without parameters returns every account, not just the first 100', async () => {
    const { body } = await list();
    expect(body.users).toHaveLength(132);
    expect(body.total).toBe(132);
    expect(body.users.map((u: { name: string }) => u.name)).toContain('user-129');
  });

  it('search runs on the server over all accounts, by name or email', async () => {
    const { body } = await list('?q=USER-12');
    expect(body.users.map((u: { name: string }) => u.name)).toEqual([
      'user-120', 'user-121', 'user-122', 'user-123', 'user-124',
      'user-125', 'user-126', 'user-127', 'user-128', 'user-129',
    ]);
    expect(body.total).toBe(10);
    expect(body.totalAll).toBe(132);
    expect((await list('?q=user-129%40example')).body.total).toBe(1);
  });

  it('% and _ in the search are literal characters, not wildcards', async () => {
    expect((await list('?q=100%25')).body.users.map((u: { name: string }) => u.name)).toEqual(['Sale 100% off']);
    expect((await list('?q=_')).body.total).toBe(0);
  });

  it('paginates with page and limit, total counts all matches', async () => {
    const page3 = await list('?limit=50&page=3');
    expect(page3.body.users).toHaveLength(32);
    expect(page3.body).toMatchObject({ total: 132, page: 3, limit: 50 });
    const both = await list('?q=user&limit=20&page=7');
    expect(both.body.users.map((u: { name: string }) => u.name)).toEqual(['user-120', 'user-121', 'user-122', 'user-123', 'user-124', 'user-125', 'user-126', 'user-127', 'user-128', 'user-129']);
    expect(both.body.total).toBe(130);
  });

  it('rejects a limit outside 1-500', async () => {
    expect((await list('?limit=0')).status).toBe(400);
    expect((await list('?limit=501')).status).toBe(400);
    expect((await list('?limit=abc')).status).toBe(400);
  });
});
