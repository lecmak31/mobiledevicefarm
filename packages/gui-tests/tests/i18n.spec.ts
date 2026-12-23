import { test, expect, open, expectNoPolish, farmDataNames, endSessions } from '../support/fixtures.js';

/**
 * Language sweep. EN: no Polish UI string and no Polish word outside user data
 * (pool/team/device/user names) on every screen the suite visits. PL: the
 * control screen must not fall back to hard-coded English.
 */
const ADMIN_SCREENS = ['/', '/dashboard', '/bookings', '/admin/users', '/admin/teams', '/admin/pools',
  '/settings/adb-keys', '/artifacts', '/settings/tokens', '/feedback', '/settings/farm'];

test.describe('No Polish in the English UI', () => {
  test('admin screens', async ({ pageAs, apiAs }) => {
    const data = await farmDataNames(await apiAs('admin'));
    const page = await pageAs('admin');
    for (const url of ADMIN_SCREENS) {
      await open(page, url);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForTimeout(700); // lists load after the heading
      await expectNoPolish(page, data);
    }
    // Audit details carry raw server/user data - check UI strings only there.
    await open(page, '/audit');
    await page.waitForTimeout(700);
    await expectNoPolish(page, data, { diacritics: false });
  });

  test('tester and viewer screens', async ({ pageAs, apiAs, env }) => {
    const data = await farmDataNames(await apiAs('admin'));
    for (const role of ['tester', 'viewer'] as const) {
      const page = await pageAs(role);
      for (const url of ['/', '/dashboard', '/bookings', '/artifacts', '/settings/tokens', '/settings/farm', `/devices/${env.devices.pixel}`]) {
        await page.goto(url);
        await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
        await page.waitForTimeout(700);
        await expectNoPolish(page, data);
      }
    }
    endSessions(env.devices.pixel);
  });
});

test.describe('Polish UI', () => {
  test.afterEach(({ env }) => endSessions(env.devices.pixel));

  test('the shell and lists are translated', async ({ pageAs }) => {
    const page = await pageAs('admin');
    await open(page, '/');
    await page.getByRole('combobox', { name: 'Language' }).selectOption('pl');
    await expect(page.getByRole('heading', { level: 1, name: 'Urządzenia' })).toBeVisible();
    await page.goto('/bookings');
    await expect(page.getByRole('heading', { level: 1, name: 'Rezerwacje urządzeń' })).toBeVisible();
    await page.getByRole('combobox', { name: 'Język' }).selectOption('en');
  });

  test('Android control tabs have no hard-coded English', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await page.addInitScript(() => localStorage.setItem('mdf.language', 'pl'));
    await page.goto(`/devices/${env.devices.pixel}`);
    await expect(page.getByRole('button', { name: 'Zwolnij urządzenie' })).toBeVisible();
    const english = /Empty directory|Upload|Type a command|\d+ lines|Error loading logcat|Remote ADB Connection|Port Forward/;
    const found: string[] = [];
    for (const name of ['Pliki', 'Powłoka', 'Logcat', 'Zdalne debugowanie']) {
      await page.getByRole('button', { name, exact: true }).click();
      await page.waitForTimeout(800);
      const m = (await page.locator('main').innerText()).match(english);
      if (m) found.push(`${name}: ${m[0]}`);
    }
    expect(found).toEqual([]);
  });
});
