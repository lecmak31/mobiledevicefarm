import { test, expect, endSessions, expectNoPolish } from '../support/fixtures.js';
import type { Page } from '@playwright/test';

/**
 * iOS control screen on a FAKE iPhone row. The server opens a real session, but
 * no provider-ios serves the serial, so the MJPEG preview and provider-backed
 * tabs show their failure states. Open issues #2 (Inspector "Refresh tree" →
 * "Action failed") and #3 (VoiceOver state unreadable) can only be judged on a
 * real iPhone — see the @hardware spec.
 */
const TABS = ['Tools', 'Device', 'Apps', 'Accessibility', 'Logs', 'Inspector'];
const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test.describe('iOS control screen', () => {
  test.afterEach(({ env }) => endSessions(env.devices.iphone));

  test('tester acquires the iPhone and every tab renders', async ({ pageAs, env, apiAs }) => {
    const page = await pageAs('tester');
    await page.goto(`/ios/${env.devices.iphone}`);
    await expect(page.getByRole('heading', { level: 1, name: 'iPhone 14 Pro' })).toBeVisible();
    await expect(page.getByText(/Apple · iOS 17\.5/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Release device' })).toBeVisible();
    const api = await apiAs('tester');
    await expect
      .poll(async () => (await api.json('GET', `/devices/${env.devices.iphone}`)).body.activeSession?.userId)
      .toBe(env.users.tester.id);

    const markers: Record<string, RegExp> = {
      Tools: /Device controls/,
      Device: /Could not load device info|Hardware/,
      Apps: /apps/,
      Accessibility: /VoiceOver \(screen reader\)/,
      Logs: /Press Start to tail the live syslog/,
      Inspector: /No UI tree — tap Refresh/,
    };
    for (const name of TABS) {
      await tab(page, name).click();
      await expect(page.getByRole('main'), `${name} tab`).toContainText(markers[name]);
    }
    await expectNoPolish(page, ['iPhone 14 Pro']);
  });

  test('release via the dialog returns to the list and frees the iPhone', async ({ pageAs, env, apiAs }) => {
    const page = await pageAs('tester');
    await page.goto(`/ios/${env.devices.iphone}`);
    await expect(page.getByRole('button', { name: 'Release device' })).toBeVisible();
    // Wait until the client knows it holds the session — before that the guard lets navigation through.
    const api = await apiAs('tester');
    await expect.poll(async () => (await api.json('GET', `/devices/${env.devices.iphone}`)).body.activeSession?.userId).toBe(env.users.tester.id);
    await page.getByRole('button', { name: 'Release device' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: /Leave and release|Release device/ }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect.poll(async () => (await api.json('GET', `/devices/${env.devices.iphone}`)).body.activeSession ?? null).toBeNull();
  });

  test('viewer gets a permission message and no session', async ({ pageAs, env, apiAs }) => {
    const page = await pageAs('viewer');
    await page.goto(`/ios/${env.devices.iphone}`);
    await expect(page.getByRole('alert')).toHaveText('You do not have permission to control this device.');
    const api = await apiAs('viewer');
    expect((await api.json('GET', `/devices/${env.devices.iphone}`)).body.activeSession ?? null).toBeNull();
  });

  test('an Android serial on the iOS route is "not found"', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await page.goto(`/ios/${env.devices.teamB}`);
    await expect(page.getByRole('alert')).toContainText(/Device not found/);
  });
});
