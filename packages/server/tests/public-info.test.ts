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
 * Version and announcement without logging in.
 *
 * The login screen must be able to say two things before anyone enters a
 * password: which farm version this is (because a "it's broken" report without
 * a version starts with a question the reporter can't answer) and whether
 * there's a planned outage right now.
 */
describe('Informacja publiczna', () => {
  let app: FastifyInstance;
  let adminToken: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    await createUser({ email: 'admin@example.com', name: 'Admin', password: PASSWORD });
    await db.update(users).set({ role: 'admin' }).where(eq(users.email, 'admin@example.com'));
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'admin@example.com', password: PASSWORD },
    });
    adminToken = JSON.parse(res.body).accessToken;
  });

  const info = () => app.inject({ method: 'GET', url: '/api/v1/public/info' });

  const setSetting = (changes: Record<string, unknown>) =>
    app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: changes,
    });

  it('podaje wersję bez tokenu', async () => {
    const res = await info();
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.version).toBeTruthy();
    expect(body.commit).toBeTruthy();
  });

  it('podaje własną etykietę pola logowania dopiero, gdy administrator ją ustawi', async () => {
    expect(JSON.parse((await info()).body).identifierLabel).toBe('');
    await setSetting({ 'auth.identifierLabel': 'Login' });
    expect(JSON.parse((await info()).body).identifierLabel).toBe('Login');
  });

  it('milczy o komunikacie, dopóki nikt go nie włączył', async () => {
    expect(JSON.parse((await info()).body).announcement).toBeNull();
  });

  it('nie zdradza treści przygotowanej, ale wyłączonej', async () => {
    // A separate toggle exists so the announcement can be written ahead of
    // time. Leaking that content pre-announces an outage the world is only
    // meant to learn about once someone turns it on.
    await setSetting({ 'announcement.text': 'W sobotę wymiana huba' });
    expect(JSON.parse((await info()).body).announcement).toBeNull();
  });

  it('podaje włączony komunikat razem z wagą', async () => {
    await setSetting({
      'announcement.enabled': true,
      'announcement.text': 'W sobotę 12.09 od 8:00 farma niedostępna',
      'announcement.level': 'warning',
    });
    expect(JSON.parse((await info()).body).announcement).toEqual({
      text: 'W sobotę 12.09 od 8:00 farma niedostępna',
      level: 'warning',
    });
  });

  it('włączony komunikat bez treści to brak komunikatu', async () => {
    await setSetting({ 'announcement.enabled': true, 'announcement.text': '   ' });
    expect(JSON.parse((await info()).body).announcement).toBeNull();
  });

  it('odrzuca wagę spoza listy i tekst ponad limit', async () => {
    const wrongLevel = await setSetting({ 'announcement.level': 'katastrofa' });
    expect(wrongLevel.statusCode).toBe(400);

    const tooLong = await setSetting({ 'announcement.text': 'x'.repeat(501) });
    expect(tooLong.statusCode).toBe(400);
  });

  it('komunikatu nie ustawia ktoś bez uprawnień', async () => {
    await createUser({ email: 'tester@example.com', name: 'Tester', password: PASSWORD });
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'tester@example.com', password: PASSWORD },
    });
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: { authorization: `Bearer ${JSON.parse(loginRes.body).accessToken}` },
      payload: { 'announcement.enabled': true },
    });
    expect(res.statusCode).toBe(403);
  });
});
