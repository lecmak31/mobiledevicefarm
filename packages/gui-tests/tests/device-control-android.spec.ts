import { test, expect, endSessions, expectNoPolish, type Role } from '../support/fixtures.js';
import type { Page } from '@playwright/test';

/**
 * Android control screen on a FAKE device (E2E-GUI-*): the row exists in the DB
 * but no provider serves it, so the preview cannot stream and provider-backed
 * tabs show their error/empty states. That is enough to check the screen shell,
 * the tab set per role, release, and the 404-not-403 rule. Live preview, input
 * and reboot need real hardware — see the @hardware spec and the test plan.
 *
 * NEVER click action buttons here (Reboot, Power, …) — even on a fake serial.
 */
const TABS = ['Tools', 'Device', 'Files', 'Apps', 'Accessibility', 'Audit', 'Shell', 'Logcat', 'Remote debug'];

const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const panel = (page: Page) => page.locator('main div.overflow-auto.min-h-0').last();

test.describe('Android control screen', () => {
  test.afterEach(({ env }) => endSessions(env.devices.pixel));

  for (const role of ['tester', 'admin'] as Role[]) {
    test(`${role}: acquires the phone, every tab renders, release returns to the list`, async ({ pageAs, env, apiAs }) => {
      const page = await pageAs(role);
      await page.goto(`/devices/${env.devices.pixel}`);
      await expect(page.getByRole('heading', { level: 1, name: 'Pixel 8' })).toBeVisible();
      await expect(page.getByText(/Google · Android 14 · SDK 34/)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Release device' })).toBeVisible();

      // The session really exists server-side and belongs to this account.
      const api = await apiAs(role);
      await expect
        .poll(async () => (await api.json('GET', `/devices/${env.devices.pixel}`)).body.activeSession?.userId)
        .toBe(env.users[role].id);

      for (const name of TABS) await expect(tab(page, name)).toBeVisible();

      const markers: Record<string, RegExp> = {
        Tools: /Quick keys/,
        Device: /Could not load device info|Battery/, // fake device: provider has no info
        Files: /sdcard|Empty directory/,
        Apps: /apps/,
        Accessibility: /Loading…|Dark mode|Font scale/,
        Audit: /Automated screen check/,
        Shell: /Type a command|ls \/sdcard/,
        Logcat: /lines|logcat/i,
        'Remote debug': /Remote ADB/,
      };
      for (const name of TABS) {
        await tab(page, name).click();
        await expect(panel(page), `${name} tab content`).toContainText(markers[name]);
      }

      await page.getByRole('button', { name: 'Release device' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('Release the device and leave?');
      await dialog.getByRole('button', { name: '4 out of 5' }).click();
      await dialog.getByRole('textbox').fill(`e2e-gui-${env.runId} release feedback from ${role}`);
      await dialog.getByRole('button', { name: 'Release device' }).click();
      await expect(page).toHaveURL(/\/$/);
      await expect
        .poll(async () => (await api.json('GET', `/devices/${env.devices.pixel}`)).body.activeSession ?? null)
        .toBeNull();
    });
  }

  test('cancelling the release dialog keeps the session', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await page.goto(`/devices/${env.devices.pixel}`);
    await page.getByRole('button', { name: 'Back to the device list, releasing the phone' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/devices/${env.devices.pixel}$`));
    await expect(page.getByRole('button', { name: 'Release device' })).toBeVisible();
  });

  test('leaving via the header nav asks before giving the phone back', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await page.goto(`/devices/${env.devices.pixel}`);
    await expect(page.getByRole('button', { name: 'Release device' })).toBeVisible();
    await page.getByRole('navigation').getByRole('link', { name: 'Bookings' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Release the device and leave?');
    await dialog.getByRole('button', { name: 'Release device' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Device bookings' })).toBeVisible();
  });

  test('a phone held by someone else shows "in use" instead of taking it', async ({ pageAs, env, apiAs }) => {
    const lead = await apiAs('lead');
    expect((await lead.json('POST', `/devices/${env.devices.pixel}/control`, {})).status).toBe(201);
    const page = await pageAs('tester');
    await page.goto(`/devices/${env.devices.pixel}`);
    await expect(page.getByText('Device is in use by another user')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Release device' })).toHaveCount(0);
  });

  test('the phone of another team is "not found" — 404, never 403', async ({ pageAs, env, apiAs }) => {
    const api = await apiAs('tester');
    expect((await api.json('GET', `/devices/${env.devices.teamB}`)).status).toBe(404);
    expect((await api.json('POST', `/devices/${env.devices.teamB}/control`, {})).status).toBe(404);
    const page = await pageAs('tester');
    await page.goto(`/devices/${env.devices.teamB}`);
    await expect(page.getByText('Device not found')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tools', exact: true })).toHaveCount(0);
  });

  test('screen texts are English in the EN UI', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await page.goto(`/devices/${env.devices.pixel}`);
    for (const name of TABS) {
      await tab(page, name).click();
      await page.waitForTimeout(300);
      await expectNoPolish(page, ['Pixel 8']);
    }
  });
});

test.describe('Android control screen — viewer (no device:control)', () => {
  test('sees device facts and a view-only explanation, no session is taken', async ({ pageAs, env, apiAs }) => {
    const page = await pageAs('viewer');
    await page.goto(`/devices/${env.devices.pixel}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Pixel 8' })).toBeVisible();
    await expect(page.getByText('List view only — you cannot take over this phone')).toBeVisible();
    await expect(page.getByText('The screen preview requires taking over the device.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Release device' })).toHaveCount(0);
    // Only the Device tab is offered.
    await expect(tab(page, 'Device')).toBeVisible();
    for (const name of TABS.filter((t) => t !== 'Device')) await expect(tab(page, name)).toHaveCount(0);
    const api = await apiAs('viewer');
    expect((await api.json('GET', `/devices/${env.devices.pixel}`)).body.activeSession ?? null).toBeNull();
  });

  test('does not get the Tools panel (Reboot, Power…) it has no tab for', async ({ pageAs, env }) => {
    const page = await pageAs('viewer');
    await page.goto(`/devices/${env.devices.pixel}`);
    await expect(page.getByText('List view only — you cannot take over this phone')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reboot' })).toHaveCount(0, { timeout: 3000 });
    await expect(page.getByRole('heading', { name: 'Quick keys' })).toHaveCount(0, { timeout: 1000 });
  });
});

test.describe('Android control screen — error states', () => {
  test.afterEach(({ env }) => endSessions(env.devices.pixel));

  test('Accessibility tab reports a failed read instead of loading forever', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await page.goto(`/devices/${env.devices.pixel}`);
    await tab(page, 'Accessibility').click();
    await page.waitForTimeout(8000);
    await expect(panel(page)).not.toHaveText('Loading…', { timeout: 1000 });
  });
});
