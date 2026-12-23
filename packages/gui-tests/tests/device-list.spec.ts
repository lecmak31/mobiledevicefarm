import { test, expect, open, searchDevices, deviceRow, suiteEnv } from '../support/fixtures.js';
import { dbExec } from '../support/db-cli.js';

/**
 * Device list. Every query is narrowed to the suite's fake rows (E2E-GUI-*), so
 * the real phones on the rack are listed but never clicked.
 */
const serialsOnScreen = async (page: import('@playwright/test').Page) =>
  (await page.getByRole('cell', { name: /^E2E-GUI-/ }).allInnerTexts()).map((s) => s.trim()).sort();

async function showOffline(page: import('@playwright/test').Page, on: boolean) {
  const toggle = page.getByRole('switch', { name: /Show offline/ });
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
}

test.describe('Device list - filters and search (tester)', () => {
  test('search narrows the table; visibility matches the tester\'s pools', async ({ pageAs, env, apiAs }) => {
    const page = await pageAs('tester');
    await open(page, '/');
    await showOffline(page, true);
    await searchDevices(page);
    const fromApi = (await (await apiAs('tester')).json('GET', '/devices?limit=500')).body.devices
      .map((d: any) => d.serial)
      .filter((s: string) => s.startsWith('E2E-GUI-'))
      .sort();
    await expect.poll(() => serialsOnScreen(page)).toEqual(fromApi);
    // Team B's phone and pool-less phones are invisible to a team A tester.
    expect(fromApi).not.toContain(env.devices.teamB);
    expect(fromApi).not.toContain(env.devices.quarantine);
    expect(fromApi).toEqual([env.devices.galaxy, env.devices.iphone, env.devices.offline, env.devices.pixel].sort());

    await searchDevices(page, 'Pixel 8');
    await expect.poll(() => serialsOnScreen(page)).toEqual([env.devices.pixel]);
    await searchDevices(page, 'no-such-device-xyz');
    await expect(page.getByText('No devices found.')).toBeVisible();
  });

  test('platform and OS filters', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await open(page, '/');
    await showOffline(page, true);
    await searchDevices(page);
    await page.getByRole('button', { name: /^iOS \(\d+\)$/ }).click();
    await expect.poll(() => serialsOnScreen(page)).toEqual([env.devices.iphone]);
    await page.getByRole('button', { name: /^Android \(\d+\)$/ }).click();
    await expect.poll(() => serialsOnScreen(page)).toEqual([env.devices.galaxy, env.devices.offline, env.devices.pixel].sort());
    await page.getByRole('combobox', { name: 'OS' }).selectOption({ label: 'Android 13' });
    await expect.poll(() => serialsOnScreen(page)).toEqual([env.devices.galaxy]);
    // Changing the platform resets a stale OS pick instead of showing nothing.
    await page.getByRole('button', { name: 'All', exact: true }).last().click();
    await expect(page.getByRole('combobox', { name: 'OS' })).toHaveValue(/^(|all)$/);
  });

  test('status tabs and the "show offline" switch', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await open(page, '/');
    await searchDevices(page);
    await page.getByRole('button', { name: /^Online \(\d+\)$/ }).click();
    await expect.poll(() => serialsOnScreen(page)).toEqual([env.devices.galaxy, env.devices.iphone, env.devices.pixel].sort());
    await page.getByRole('button', { name: /^Offline \(\d+\)$/ }).click();
    await expect.poll(() => serialsOnScreen(page)).toEqual([env.devices.offline]);

    await page.getByRole('button', { name: /^All \(\d+\)$/ }).click();
    const toggle = page.getByRole('switch', { name: /Show offline/ });
    if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
    await expect.poll(() => serialsOnScreen(page)).toContain(env.devices.offline);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect.poll(() => serialsOnScreen(page)).not.toContain(env.devices.offline);
    // The Offline tab still lists them, whatever the switch says.
    await page.getByRole('button', { name: /^Offline \(\d+\)$/ }).click();
    await expect.poll(() => serialsOnScreen(page)).toEqual([env.devices.offline]);
    await page.getByRole('button', { name: /^All \(\d+\)$/ }).click();
    await toggle.click();
  });

  test('tester has no Retired tab and no Retire buttons', async ({ pageAs }) => {
    const page = await pageAs('tester');
    await open(page, '/');
    await searchDevices(page);
    await expect(page.getByRole('cell', { name: /^E2E-GUI-/ }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retired', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Retire', exact: true })).toHaveCount(0);
  });

  test('device links open the right control screen per platform', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await open(page, '/');
    await searchDevices(page);
    await expect(deviceRow(page, env.devices.pixel).getByRole('link')).toHaveAttribute('href', `/devices/${env.devices.pixel}`);
    await expect(deviceRow(page, env.devices.iphone).getByRole('link')).toHaveAttribute('href', `/ios/${env.devices.iphone}`);
    // Offline phones are not clickable.
    await expect(deviceRow(page, env.devices.offline).getByRole('link')).toHaveCount(0);
  });
});

test.describe('Device list - roles', () => {
  test('viewer sees the list with an explanation and no device links', async ({ pageAs }) => {
    const page = await pageAs('viewer');
    await open(page, '/');
    await searchDevices(page);
    await expect(page.getByRole('cell', { name: /^E2E-GUI-/ }).first()).toBeVisible();
    await expect(page.getByText(/Your role \(viewer\) allows browsing the device list but not taking phones over/)).toBeVisible();
    await expect(page.locator('a[href^="/devices/"], a[href^="/ios/"]')).toHaveCount(0);
  });

  test('admin sees team B and pool-less phones too', async ({ pageAs, env }) => {
    const page = await pageAs('admin');
    await open(page, '/');
    await searchDevices(page);
    await expect.poll(() => serialsOnScreen(page)).toEqual(
      expect.arrayContaining([env.devices.teamB, env.devices.quarantine, env.devices.spare])
    );
    await expect(deviceRow(page, env.devices.quarantine)).toContainText('Unassigned');
  });

  test('admin retires an offline phone and restores it from the Retired tab', async ({ pageAs, env }) => {
    const page = await pageAs('admin');
    await open(page, '/');
    await searchDevices(page, env.devices.offline);
    const row = deviceRow(page, env.devices.offline);
    await row.getByRole('button', { name: 'Retire', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`Retire ${env.devices.offline}?`);
    await dialog.getByRole('button', { name: 'Retire' }).click();
    await expect(row).toHaveCount(0);

    await page.getByRole('button', { name: 'Retired', exact: true }).click();
    await searchDevices(page, 'E2E-GUI');
    await expect(deviceRow(page, env.devices.retired)).toBeVisible();
    await deviceRow(page, env.devices.offline).getByRole('button', { name: 'Restore' }).click();
    await expect(deviceRow(page, env.devices.offline)).toHaveCount(0);
    await page.getByRole('button', { name: /^All \(\d+\)$/ }).click();
    await expect(deviceRow(page, env.devices.offline)).toBeVisible();
  });

  test('online phones cannot be retired', async ({ pageAs, env }) => {
    const page = await pageAs('admin');
    await open(page, '/');
    await searchDevices(page, env.devices.galaxy);
    await expect(deviceRow(page, env.devices.galaxy)).toBeVisible();
    await expect(deviceRow(page, env.devices.galaxy).getByRole('button', { name: 'Retire' })).toHaveCount(0);
  });

  test.afterAll(() => {
    // The retire spec restores the phone itself; this covers a failure mid-way.
    dbExec({ op: 'unretire', serial: suiteEnv().devices.offline });
  });
});
