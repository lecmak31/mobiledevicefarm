import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users, appSettings } from '../src/db/schema.js';
import { getSetting, SETTINGS } from '../src/services/settings.service.js';

const PASSWORD = 'HasloTestowe2026Dobre';

/**
 * Global farm settings.
 *
 * The registry is closed, and a missing row means "default value", not
 * "disabled" — so changing the default in code takes effect for everyone who
 * hasn't overridden it.
 */
describe('Ustawienia globalne', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let testerToken: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  async function login(email: string) {
    await createUser({ email, name: email, password: PASSWORD });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: PASSWORD },
    });
    return JSON.parse(res.body).accessToken as string;
  }

  beforeEach(async () => {
    await resetDatabase();
    adminToken = await login('admin@example.com');
    await db.update(users).set({ role: 'admin' }).where(eq(users.email, 'admin@example.com'));
    adminToken = await login('admin@example.com');
    testerToken = await login('tester@example.com');
  });

  const get = (token: string) =>
    app.inject({
      method: 'GET',
      url: '/api/v1/settings',
      headers: { authorization: `Bearer ${token}` },
    });

  const patch = (token: string, body: Record<string, unknown>) =>
    app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: body,
    });

  it('zwraca wartości domyślne, gdy nikt nic nie zmienił', async () => {
    const { settings } = JSON.parse((await get(testerToken)).body);
    expect(settings['artifacts.logcat.enabled']).toBe(SETTINGS['artifacts.logcat.enabled'].default);
    expect(settings['artifacts.retentionDays']).toBe(SETTINGS['artifacts.retentionDays'].default);
  });

  it('pozwala każdemu odczytać ustawienia', async () => {
    // The UI needs to know whether collection is on, so it doesn't promise
    // logs that won't exist.
    expect((await get(testerToken)).statusCode).toBe(200);
  });

  it('nie pozwala zwykłemu użytkownikowi ich zmienić', async () => {
    const res = await patch(testerToken, { 'artifacts.logcat.enabled': false });
    expect(res.statusCode).toBe(403);
  });

  it('administrator zmienia i wartość obowiązuje', async () => {
    const res = await patch(adminToken, { 'artifacts.logcat.enabled': false });
    expect(res.statusCode).toBe(200);
    expect(await getSetting('artifacts.logcat.enabled')).toBe(false);
  });

  // A stored copy of a default value pinned it: a later default in code never
  // reached the farm. Setting a value back to its default removes the row.
  it('powrót do wartości domyślnej nie zostawia zapisanego wiersza', async () => {
    await patch(adminToken, { 'artifacts.logcat.enabled': false, 'alerts.offlineMinutes': 30 });
    expect(await db.select().from(appSettings)).toHaveLength(2);

    const res = await patch(adminToken, {
      'artifacts.logcat.enabled': SETTINGS['artifacts.logcat.enabled'].default,
      'alerts.offlineMinutes': SETTINGS['alerts.offlineMinutes'].default,
    });
    expect(res.statusCode).toBe(200);
    expect(await db.select().from(appSettings)).toHaveLength(0);
    expect(await getSetting('alerts.offlineMinutes')).toBe(SETTINGS['alerts.offlineMinutes'].default);
  });

  it('odrzuca nieznany klucz', async () => {
    // The registry is closed — otherwise settings would turn into a dumping
    // ground of keys nobody reads and nobody can remove.
    const res = await patch(adminToken, { 'wymyslone.cos': true });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).problems[0]).toContain('nieznane');
    expect(JSON.parse(res.body).code).toBe('invalid_settings');
  });

  it.each([
    ['poza zakresem', { 'artifacts.retentionDays': 9999 }],
    ['zły typ', { 'artifacts.retentionDays': 'dużo' }],
    ['zły typ logicznej', { 'artifacts.logcat.enabled': 'tak' }],
  ])('odrzuca wartość: %s', async (_label, body) => {
    expect((await patch(adminToken, body)).statusCode).toBe(400);
  });

  it('nie zapisuje niczego, gdy choć jedna wartość jest zła', async () => {
    // A partially applied change would leave the farm in a state nobody asked for.
    await patch(adminToken, {
      'artifacts.logcat.enabled': false,
      'artifacts.retentionDays': 9999,
    });
    expect(await getSetting('artifacts.logcat.enabled')).toBe(true);
  });

  describe('ukrywanie zakładek', () => {
    it('domyślnie nie ukrywa niczego', async () => {
      // A missing row means "default value", so a fresh farm shows everything,
      // not nothing.
      expect(await getSetting('nav.hidden')).toEqual([]);
    });

    it('zapisuje listę ukrytych zakładek', async () => {
      const res = await patch(adminToken, { 'nav.hidden': ['/artifacts', '/bookings'] });
      expect(res.statusCode).toBe(200);
      expect(await getSetting('nav.hidden')).toEqual(['/artifacts', '/bookings']);
    });

    it('przyjmuje pustą listę jako odsłonięcie wszystkiego', async () => {
      await patch(adminToken, { 'nav.hidden': ['/artifacts'] });
      await patch(adminToken, { 'nav.hidden': [] });
      expect(await getSetting('nav.hidden')).toEqual([]);
    });

    it('odrzuca ścieżkę spoza listy ukrywalnych', async () => {
      // The set is closed for the same reason as the settings registry:
      // otherwise you could save hiding something that isn't in the bar.
      const res = await patch(adminToken, { 'nav.hidden': ['/wymyslona'] });
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).problems[0]).toContain('nieznana pozycja');
    });

    it('nie pozwala ukryć urządzeń ani ustawień farmy', async () => {
      // The first is the home page; the second would remove access to the very
      // toggle used to hide them.
      for (const path of ['/', '/settings/farm']) {
        const res = await patch(adminToken, { 'nav.hidden': [path] });
        expect(res.statusCode, path).toBe(400);
      }
    });

    it.each([
      ['nie lista', 'wszystko'],
      ['lista liczb', [1, 2]],
      ['lista zagnieżdżona', [['/artifacts']]],
    ])('odrzuca wartość: %s', async (_label, value) => {
      expect((await patch(adminToken, { 'nav.hidden': value })).statusCode).toBe(400);
    });

    it('zwykły użytkownik nie zmieni widoczności zakładek', async () => {
      const res = await patch(testerToken, { 'nav.hidden': ['/artifacts'] });
      expect(res.statusCode).toBe(403);
    });

    it('lista ukrywalnych zakładek jest widoczna w definicjach', async () => {
      // The UI draws the checkboxes from the definitions, so an empty value set
      // would give a page with no toggle at all.
      const { definitions } = JSON.parse((await get(testerToken)).body);
      expect(definitions['nav.hidden'].values).toContain('/artifacts');
      expect(definitions['nav.hidden'].values).not.toContain('/settings/farm');
    });
  });

  it('ignoruje wartość o złym typie wpisaną wprost do bazy', async () => {
    // A setting must always return something sensible, not crash the caller.
    await db.insert(appSettings).values({
      key: 'artifacts.retentionDays',
      value: 'popsute' as never,
    });
    expect(await getSetting('artifacts.retentionDays')).toBe(14);
  });

  it('ignoruje listę z nieznaną pozycją wpisaną wprost do bazy', async () => {
    await db.insert(appSettings).values({
      key: 'nav.hidden',
      value: ['/artifacts', '/czegos-takiego-nie-ma'] as never,
    });
    expect(await getSetting('nav.hidden')).toEqual([]);
  });

  /**
   * Allow-list of apps that cleanup won't force-stop.
   *
   * This list goes straight into `am force-stop` on the phone, so we validate
   * the shape of the entries before saving — not on the way to the device shell.
   */
  it('przyjmuje poprawne nazwy pakietów', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { 'cleanup.keepRunning': ['com.firma.agent', 'com.example.terminal'] },
    });

    expect(res.statusCode).toBe(200);
  });

  it('odrzuca wpis, który nie jest nazwą pakietu', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { 'cleanup.keepRunning': ['com.firma.agent; rm -rf /'] },
    });

    expect(res.statusCode).toBe(400);
  });

  it('pusta lista jest poprawna — to farma bez wyjątków', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { 'cleanup.keepRunning': [] },
    });

    expect(res.statusCode).toBe(200);
  });

});
