import type { Browser, Page } from '@playwright/test';
import { test, expect, open, endSessions, knownBug, restoreFarmSettings, searchDevices, deviceRow, type Api } from '../support/fixtures.js';
import { dbExec } from '../support/db-cli.js';

/**
 * Farm settings with a VISIBLE effect: each test changes a setting through the
 * Settings screen (as an admin would), checks the effect where users see it, and
 * afterEach puts app_settings back exactly (restoreFarmSettings — the form saves
 * every key, not only the edited one).
 *
 * These settings are farm-wide, so for a few seconds real users of this farm see
 * the change too (an announcement, a hidden tab, closed sign-up). Keep each window
 * short; never leave anything switched on outside a test.
 */

type Section = 'Announcement' | 'Accounts' | 'Artifacts' | 'Alerts' | 'Cleanup' | 'Interface';

async function openSettings(page: Page, section: Section) {
  await open(page, '/settings/farm');
  await expect(page.getByRole('heading', { level: 1, name: 'Farm settings' })).toBeVisible();
  await page.getByRole('button', { name: new RegExp(`^${section}`) }).click();
}

async function switchSection(page: Page, section: Section) {
  await page.getByRole('button', { name: new RegExp(`^${section}`) }).click();
}

async function save(page: Page) {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
}

/** A browser with no session — what someone sees before signing in. */
async function anonymousPage(browser: Browser, baseURL: string) {
  const ctx = await browser.newContext({ baseURL, locale: 'en-US', storageState: { cookies: [], origins: [] } });
  await ctx.addInitScript(() => {
    localStorage.setItem('mdf.language', 'en');
    localStorage.setItem('mdf.theme', 'light');
  });
  const page = await ctx.newPage();
  return { page, close: () => ctx.close() };
}

async function login(page: Page) {
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
}

/** Opens a phone from the device list — a client-side navigation, so the app (and its loaded settings) stays. */
async function openFromList(page: Page, serial: string) {
  if (new URL(page.url()).pathname !== '/') await open(page, '/');
  await searchDevices(page);
  await deviceRow(page, serial).getByRole('link').click();
}

async function currentSettings(api: Api): Promise<Record<string, any>> {
  return (await api.json('GET', '/settings')).body.settings;
}

const navLinks = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link');

test.describe('Farm settings → visible effects', () => {
  test.afterEach(() => restoreFarmSettings());

  test('announcement: banner under the header and on the login card, level drives colour and dismissal', async ({ pageAs, browser, baseURL, env, apiAs }) => {
    const marker = `e2e-gui-${env.runId} maintenance ${Date.now()}`;
    const admin = await pageAs('admin');
    const anon = await anonymousPage(browser, baseURL!);
    try {
      await openSettings(admin, 'Announcement');
      await admin.getByRole('checkbox', { name: /^Show an announcement/ }).check();
      await admin.getByPlaceholder(/Saturday 12\.09/).fill(marker);
      await admin.getByRole('combobox', { name: 'Severity' }).selectOption({ label: 'Outage' });
      await save(admin);
      expect((await (await apiAs('tester')).json('GET', '/public/info')).body.announcement).toEqual({ text: marker, level: 'critical' });

      // The header reads /public/info once per page load.
      await admin.reload();
      const bar = admin.getByRole('status').filter({ hasText: marker });
      await expect(bar).toBeVisible();
      await expect(bar).toHaveClass(/bg-danger-surface/);
      await expect(admin.getByRole('banner').getByText(marker)).toHaveCount(0); // under the header, not in it
      await expect(bar.getByRole('button', { name: 'Dismiss' })).toHaveCount(0); // an outage stays

      await login(anon.page);
      const card = anon.page.getByRole('status').filter({ hasText: marker });
      await expect(card).toBeVisible();
      await expect(card).toHaveClass(/bg-danger-surface/);
      await expect(card).toHaveClass(/rounded-lg/);

      // Warning: amber, and it can be dismissed for the session.
      await switchSection(admin, 'Announcement');
      await admin.getByRole('combobox', { name: 'Severity' }).selectOption({ label: 'Warning' });
      await save(admin);
      await anon.page.reload();
      await expect(card).toHaveClass(/bg-warn-surface/);
      await card.getByRole('button', { name: 'Dismiss' }).click();
      await expect(card).toHaveCount(0);

      // Switched off: the text stays in the form, the banner goes.
      await admin.reload();
      await switchSection(admin, 'Announcement');
      await admin.getByRole('checkbox', { name: /^Show an announcement/ }).uncheck();
      await save(admin);
      await expect(admin.getByPlaceholder(/Saturday 12\.09/)).toHaveValue(marker);
      await admin.reload();
      await expect(admin.getByText(marker)).toHaveCount(0);
      const fresh = await anonymousPage(browser, baseURL!);
      await login(fresh.page);
      await expect(fresh.page.getByText(marker)).toHaveCount(0);
      await fresh.close();
    } finally {
      await anon.close();
    }
  });

  test('sign-up: the login link follows auth.signup.enabled', async ({ pageAs, browser, baseURL }) => {
    const admin = await pageAs('admin');
    const anon = await anonymousPage(browser, baseURL!);
    try {
      await openSettings(admin, 'Accounts');
      const toggle = admin.getByRole('checkbox', { name: /^Allow people to create their own accounts/ });

      await toggle.setChecked(false);
      await save(admin);
      await login(anon.page);
      await expect(anon.page.getByLabel('Name or e-mail')).toBeVisible();
      await expect(anon.page.getByRole('button', { name: /Create one/ })).toHaveCount(0);

      await toggle.setChecked(true);
      await save(admin);
      await anon.page.reload();
      await anon.page.getByRole('button', { name: /Create one/ }).click();
      await expect(anon.page.getByRole('heading', { name: 'Create an account' })).toBeVisible();
    } finally {
      await anon.close();
    }
  });

  test('identifier label: login, sign-up and the admin user list use auth.identifierLabel', async ({ pageAs, browser, baseURL }) => {
    const admin = await pageAs('admin');
    const anon = await anonymousPage(browser, baseURL!);
    try {
      await openSettings(admin, 'Accounts');
      await admin.getByRole('checkbox', { name: /^Allow people to create their own accounts/ }).setChecked(true);
      await admin.getByRole('textbox', { name: 'Login field label' }).fill('Employee ID');
      await save(admin);

      await login(anon.page);
      await expect(anon.page.getByLabel('Employee ID or e-mail')).toBeVisible();
      await expect(anon.page.getByLabel('Name or e-mail')).toHaveCount(0);
      await anon.page.getByRole('button', { name: /Create one/ }).click();
      await expect(anon.page.getByLabel('Employee ID', { exact: true })).toBeVisible();

      await open(admin, '/admin/users');
      await expect(admin.getByRole('columnheader', { name: 'Employee ID' })).toBeVisible();

      // Cleared: back to the built-in, localized name.
      await openSettings(admin, 'Accounts');
      await admin.getByRole('textbox', { name: 'Login field label' }).fill('');
      await save(admin);
      await anon.page.goto('/login');
      await expect(anon.page.getByLabel('Name or e-mail')).toBeVisible();
    } finally {
      await anon.close();
    }
  });

  test('nav.hidden: an unchecked tab leaves the bar for everyone and its URL redirects home', async ({ pageAs }) => {
    const admin = await pageAs('admin');
    await openSettings(admin, 'Interface');
    const group = admin.getByRole('group', { name: 'Navigation tabs' });
    await group.getByRole('checkbox', { name: 'Bookings', exact: true }).uncheck();
    // The form works on a copy: nothing moves before saving.
    await expect(navLinks(admin).filter({ hasText: 'Bookings' })).toHaveCount(1);
    await save(admin);
    // …and after saving the bar follows without a reload.
    await expect(navLinks(admin).filter({ hasText: 'Bookings' })).toHaveCount(0);

    const tester = await pageAs('tester');
    await open(tester, '/');
    await expect(navLinks(tester).filter({ hasText: 'Dashboard' })).toHaveCount(1);
    await expect(navLinks(tester).filter({ hasText: 'Bookings' })).toHaveCount(0);
    await tester.goto('/bookings');
    await expect(tester).toHaveURL(/\/$/);
    await expect(tester.getByRole('heading', { level: 1, name: 'Devices' })).toBeVisible();

    await switchSection(admin, 'Interface');
    await group.getByRole('checkbox', { name: 'Bookings', exact: true }).check();
    await save(admin);
    await expect(navLinks(admin).filter({ hasText: 'Bookings' })).toHaveCount(1);
    await tester.goto('/bookings');
    await expect(tester.getByRole('heading', { level: 1, name: 'Device bookings' })).toBeVisible();
  });

  test('apps.openUrlDefault prefills "Open URL" on the Android and iOS Tools tabs', async ({ pageAs, env }) => {
    const url = `https://e2e-gui.invalid/builds/${env.runId}`;
    const page = await pageAs('tester');
    try {
      const admin = await pageAs('admin');
      await openSettings(admin, 'Interface');
      await admin.getByRole('textbox', { name: 'Default “Open URL” address' }).fill(url);
      await save(admin);

      // Opening a phone from inside the app (settings already loaded).
      await openFromList(page, env.devices.pixel);
      await expect(page.getByRole('heading', { level: 1, name: 'Pixel 8' })).toBeVisible();
      await expect(page.getByPlaceholder('https://example.com')).toHaveValue(url);
      await page.getByRole('button', { name: 'Release device' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Release device' }).click();
      await expect(page).toHaveURL(/\/$/);

      await openFromList(page, env.devices.iphone);
      await expect(page.getByRole('heading', { level: 1, name: 'iPhone 14 Pro' })).toBeVisible();
      await expect(page.getByPlaceholder('https://…')).toHaveValue(url);
    } finally {
      endSessions(env.devices.pixel);
      endSessions(env.devices.iphone);
    }
  });

  test('apps.openUrlDefault on a direct load of the iOS screen (refresh / link)', async ({ pageAs, env }) => {
    // Known bug: IosControl reads the setting once, in useState's initial value,
    // while GET /settings is still in flight on a fresh page load.
    knownBug('iOS "Open URL" misses apps.openUrlDefault when the screen is the first page loaded');
    const url = `https://e2e-gui.invalid/direct/${env.runId}`;
    try {
      const admin = await pageAs('admin');
      await openSettings(admin, 'Interface');
      await admin.getByRole('textbox', { name: 'Default “Open URL” address' }).fill(url);
      await save(admin);

      const page = await pageAs('tester');
      await page.goto(`/ios/${env.devices.iphone}`);
      await expect(page.getByRole('heading', { level: 1, name: 'iPhone 14 Pro' })).toBeVisible();
      await expect(page.getByPlaceholder('https://…')).toHaveValue(url, { timeout: 5000 });
    } finally {
      endSessions(env.devices.iphone);
    }
  });

  test('sms.reader.enabled: the SMS tab appears on the Android control screen only when on', async ({ pageAs, apiAs, env }) => {
    // There is no switch for this key on the Settings screen (see the known bug
    // below), so it is set the only way an admin can: through the API.
    const adminApi = await apiAs('admin');
    const page = await pageAs('tester');
    try {
      expect((await adminApi.json('PATCH', '/settings', { 'sms.reader.enabled': false })).status).toBe(200);
      await page.goto(`/devices/${env.devices.pixel}`);
      await expect(page.getByRole('button', { name: 'Tools', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'SMS', exact: true })).toHaveCount(0);

      expect((await adminApi.json('PATCH', '/settings', { 'sms.reader.enabled': true })).status).toBe(200);
      await page.reload();
      await page.getByRole('button', { name: 'SMS', exact: true }).click();
      // Fake device: no provider answers, so the tab shows its failure state.
      await expect(page.getByText(/Could not read messages|No messages|SMS reader is disabled/)).toBeVisible();
      await expect(page.getByText('The SMS reader is disabled. An admin can enable it in Settings.')).toHaveCount(0);
    } finally {
      endSessions(env.devices.pixel);
    }
  });

  test('the Settings screen offers switches for the SMS reader and crash capture', async ({ pageAs }) => {
    knownBug('sms.reader.enabled and artifacts.crash.enabled are in the registry but have no control on the Settings screen');
    const page = await pageAs('admin');
    await open(page, '/settings/farm');
    const found = { sms: 0, crash: 0 };
    for (const section of ['Announcement', 'Accounts', 'Artifacts', 'Alerts', 'Cleanup', 'Interface'] as Section[]) {
      await switchSection(page, section);
      found.sms += await page.getByRole('checkbox', { name: /SMS/i }).count();
      found.crash += await page.getByRole('checkbox', { name: /crash/i }).count();
    }
    expect(found.sms, 'SMS reader switch').toBeGreaterThan(0);
    expect(found.crash, 'crash capture switch').toBeGreaterThan(0);
  });
});

test.describe('Farm settings → alert thresholds on the dashboard', () => {
  test.afterEach(() => restoreFarmSettings());

  /** Health values the setup gives every fake device. */
  const HEALTHY = { batteryLevel: '87', batteryPowered: 'true', batteryTemperature: '29' };

  test('raising thresholds through the form clears the matching "Needs attention" rows', async ({ pageAs, apiAs, env }) => {
    const admin = await apiAs('admin');
    const before = await currentSettings(admin);
    test.skip(before['alerts.enabled'] !== true, 'alerts are switched off on this farm');
    const temp = Number(before['alerts.temperatureC']);
    const battery = Number(before['alerts.batteryPercent']);
    const offline = Number(before['alerts.offlineMinutes']);
    test.skip(temp >= 55 || battery <= 10 || offline >= 120, 'farm thresholds already beyond what this test sets');

    // Real phones must not be in the band the new thresholds move — their alerts
    // would close now and reopen after the restore.
    const devices = [
      ...(await admin.json('GET', '/devices?limit=500')).body.devices,
    ].filter((d: any) => !String(d.serial).startsWith('E2E-'));
    const silentMin = (d: any) => (d.lastHeartbeat ? (Date.now() - new Date(d.lastHeartbeat).getTime()) / 60_000 : Infinity);
    const touched = devices.filter(
      (d: any) =>
        (d.batteryTemperature != null && d.batteryTemperature > temp && d.batteryTemperature <= 55) ||
        (d.batteryPowered === false && d.batteryLevel != null && d.batteryLevel >= 10 && d.batteryLevel < battery) ||
        (silentMin(d) > offline && silentMin(d) <= 120)
    );
    test.skip(touched.length > 0, `real devices in the threshold band: ${touched.map((d: any) => d.serial).join(', ')}`);

    const page = await pageAs('admin');
    const attention = (serial: string, text: RegExp) => page.getByRole('listitem').filter({ hasText: serial }).filter({ hasText: text });
    try {
      dbExec({ op: 'set-health', serial: env.devices.galaxy, batteryTemperature: '50' });
      dbExec({ op: 'set-health', serial: env.devices.teamB, batteryLevel: '15', batteryPowered: 'false' });
      expect((await admin.json('POST', '/alerts/refresh')).status).toBe(200);

      await open(page, '/dashboard');
      await expect(page.getByText('Needs attention')).toBeVisible();
      await expect(attention(env.devices.galaxy, new RegExp(`above the ${temp}°C threshold`))).toBeVisible();
      await expect(attention(env.devices.teamB, /battery 15% and not charging/)).toBeVisible();
      await expect(attention(env.devices.offline, /has been silent/)).toBeVisible();
      await expect(attention(env.devices.quarantine, /has been silent/)).toBeVisible();

      await openSettings(page, 'Alerts');
      await page.getByRole('spinbutton', { name: 'Temperature above' }).fill('55');
      await page.getByRole('spinbutton', { name: 'Battery below' }).fill('10');
      await page.getByRole('spinbutton', { name: 'No signal for longer than' }).fill('120');
      await save(page);
      expect((await admin.json('POST', '/alerts/refresh')).status).toBe(200);

      await open(page, '/dashboard');
      await expect(page.getByRole('heading', { name: 'Fleet health' })).toBeVisible();
      await expect(attention(env.devices.galaxy, /above the/)).toHaveCount(0);
      await expect(attention(env.devices.teamB, /battery/)).toHaveCount(0);
      await expect(attention(env.devices.offline, /has been silent/)).toHaveCount(0); // 1 h < 120 min
      await expect(attention(env.devices.quarantine, /has been silent/)).toBeVisible(); // 3 h > 120 min
    } finally {
      dbExec({ op: 'set-health', serial: env.devices.galaxy, ...HEALTHY });
      dbExec({ op: 'set-health', serial: env.devices.teamB, ...HEALTHY });
      restoreFarmSettings();
      await admin.json('POST', '/alerts/refresh'); // re-open what the restored thresholds call for
    }
  });

  test('switching alerts off clears "Needs attention"', async ({ pageAs, apiAs, env }) => {
    // Known bug: evaluateDeviceAlerts() returns early when alerts.enabled is false,
    // without closing the open alerts — the dashboard keeps showing a frozen list.
    knownBug('alerts.enabled=false leaves the already-open alerts on the dashboard');
    const admin = await apiAs('admin');
    test.skip((await currentSettings(admin))['alerts.enabled'] !== true, 'alerts are switched off on this farm');
    await admin.json('POST', '/alerts/refresh');

    const page = await pageAs('admin');
    await openSettings(page, 'Alerts');
    await page.getByRole('checkbox', { name: 'Report phone problems' }).uncheck();
    await expect(page.getByRole('spinbutton', { name: 'Temperature above' })).toBeDisabled();
    await save(page);
    await admin.json('POST', '/alerts/refresh');
    try {
      await open(page, '/dashboard');
      await expect(page.getByRole('heading', { name: 'Fleet health' })).toBeVisible();
      await expect(page.getByRole('listitem').filter({ hasText: env.devices.quarantine })).toHaveCount(0, { timeout: 5000 });
    } finally {
      restoreFarmSettings();
      await admin.json('POST', '/alerts/refresh');
    }
  });
});

test.describe('Farm settings → the form itself', () => {
  test.afterEach(() => restoreFarmSettings());

  test('every form-only setting round-trips: edit, save, stored by the server, shown after reload', async ({ pageAs, apiAs }) => {
    const admin = await apiAs('admin');
    const page = await pageAs('admin');
    await openSettings(page, 'Announcement');
    // Text only — the switch stays as it is, so no banner reaches real users.
    await page.getByPlaceholder(/Saturday 12\.09/).fill('e2e-gui prepared text');
    await page.getByRole('combobox', { name: 'Severity' }).selectOption('warning');

    await switchSection(page, 'Artifacts');
    await page.getByRole('checkbox', { name: /^Collect logcat/ }).setChecked(false);
    const actions = page.getByRole('checkbox', { name: /^Record session actions/ });
    const redact = page.getByRole('checkbox', { name: /^Hide password-field text/ });
    await actions.setChecked(false);
    await expect(redact).toBeDisabled(); // depends on the action log
    await actions.setChecked(true);
    await expect(redact).toBeEnabled();
    await redact.setChecked(true);
    const numbers = page.locator('input[type="number"]');
    await expect(numbers.nth(0)).toHaveAttribute('max', '365');
    await expect(numbers.nth(1)).toHaveAttribute('max', '30');
    await numbers.nth(0).fill('21');
    await numbers.nth(1).fill('7');

    await switchSection(page, 'Alerts');
    await page.getByRole('spinbutton', { name: 'Session longer than' }).fill('12');

    await switchSection(page, 'Cleanup');
    await page.getByPlaceholder(/com\.firma\.agent/).fill('com.e2e.gui.keep\n\n  com.e2e.gui.tool  ');
    await page.getByPlaceholder(/com\.firma\.apka/).fill('com.e2e.gui.build');

    await switchSection(page, 'Interface');
    await page.getByPlaceholder(/com\.example\.bankingapp/).fill('com.e2e.gui.pinned');

    // Every touched section carries the unsaved dot.
    for (const s of ['Announcement', 'Artifacts', 'Alerts', 'Cleanup', 'Interface']) {
      await expect(page.getByRole('button', { name: new RegExp(`^${s}`) }).locator('span[title="This section has unsaved changes"]')).toBeVisible();
    }
    await expect(page.getByRole('button', { name: /^Accounts/ }).locator('span[title="This section has unsaved changes"]')).toHaveCount(0);
    await save(page);
    await expect(page.locator('span[title="This section has unsaved changes"]')).toHaveCount(0);

    const stored = await currentSettings(admin);
    expect(stored).toMatchObject({
      'announcement.text': 'e2e-gui prepared text',
      'announcement.level': 'warning',
      'artifacts.logcat.enabled': false,
      'artifacts.actions.enabled': true,
      'artifacts.actions.redactPasswords': true,
      'artifacts.retentionDays': 21,
      'recording.maxMinutes': 7,
      'alerts.sessionHours': 12,
      'cleanup.keepRunning': ['com.e2e.gui.keep', 'com.e2e.gui.tool'],
      'cleanup.keepInstalled': ['com.e2e.gui.build'],
      'apps.pinned': ['com.e2e.gui.pinned'],
    });

    await page.reload();
    await switchSection(page, 'Artifacts');
    await expect(page.getByRole('checkbox', { name: /^Collect logcat/ })).not.toBeChecked();
    await expect(page.locator('input[type="number"]').nth(0)).toHaveValue('21');
    await switchSection(page, 'Cleanup');
    await expect(page.getByPlaceholder(/com\.firma\.agent/)).toHaveValue('com.e2e.gui.keep\ncom.e2e.gui.tool');
  });

  test('a value the server rejects shows the error and changes nothing', async ({ pageAs, apiAs }) => {
    const admin = await apiAs('admin');
    const before = await currentSettings(admin);
    const page = await pageAs('admin');
    await openSettings(page, 'Artifacts');
    // min=1 on the input is only a hint for the spinner — typing 0 is possible.
    await page.locator('input[type="number"]').first().fill('0');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Invalid settings')).toBeVisible();
    await expect(page.getByText('Settings saved.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Artifacts/ }).locator('span[title="This section has unsaved changes"]')).toBeVisible();
    expect(await currentSettings(admin)).toEqual(before);
  });

  test('a lead sees every section read-only', async ({ pageAs }) => {
    const page = await pageAs('lead');
    await openSettings(page, 'Announcement');
    await expect(page.getByText('Only an administrator can change these.')).toBeVisible();
    for (const section of ['Announcement', 'Accounts', 'Artifacts', 'Alerts', 'Cleanup', 'Interface'] as Section[]) {
      await switchSection(page, section);
      const fields = page.locator('main').locator('input, textarea, select');
      expect(await fields.count(), section).toBeGreaterThan(0);
      for (const f of await fields.all()) await expect(f, section).toBeDisabled();
    }
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  });
});
