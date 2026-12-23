import { test, expect } from '../support/fixtures.js';

/**
 * @hardware - REAL phones. Excluded by grepInvert and skipped unless
 * GUI_HARDWARE=1. Each test takes a real session, so run only when nobody else
 * is using the rack, with the serials of phones you may take:
 *
 *   GUI_HARDWARE=1 GUI_ANDROID_SERIAL=<serial> GUI_IOS_SERIAL=<udid> pnpm test:gui -- --grep @hardware
 *
 * Never reboots, never unplugs - those stay manual (notes/en/test-plan.md).
 */
const hardware = process.env.GUI_HARDWARE === '1';
const android = process.env.GUI_ANDROID_SERIAL;
const ios = process.env.GUI_IOS_SERIAL;

test.describe('@hardware real devices', () => {
  test.skip(!hardware, 'GUI_HARDWARE=1 not set — real phones are never touched by default');
  test.describe.configure({ timeout: 120_000 });

  test('@hardware Android: live preview streams and the session is released', async ({ pageAs }) => {
    test.skip(!android, 'GUI_ANDROID_SERIAL not set');
    const page = await pageAs('admin');
    await page.goto(`/devices/${android}`);
    await expect(page.getByText('Streaming')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Device', exact: true }).click();
    await expect(page.getByText('Battery')).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Accessibility', exact: true }).click();
    await expect(page.getByText('Font scale')).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Audit', exact: true }).click();
    await page.getByRole('button', { name: 'Check current screen' }).click();
    // Issue #1: findings must be English in the EN UI.
    await expect(page.getByText(/to review across|Nothing found on this screen|Could not read this screen/)).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('main')).not.toContainText(/[ąćęłńóśźż]/);
    await page.getByRole('button', { name: 'Release device' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Release device' }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test('@hardware iOS: fast H.264 preview draws real frames and taps reach the phone', async ({ pageAs }) => {
    test.skip(!ios, 'GUI_IOS_SERIAL not set');
    const page = await pageAs('admin');
    await page.goto(`/ios/${ios}`);
    const video = page.getByTestId('ios-video');
    // The provider captures over CoreMediaIO; the page decodes with WebCodecs.
    await expect(video).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => video.evaluate((c: HTMLCanvasElement) => c.width), { timeout: 15_000 }).toBeGreaterThan(1000);
    // Not a black canvas: the frame has varied pixels (icons, wallpaper).
    const spread = await video.evaluate((c: HTMLCanvasElement) => {
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      let min = 255, max = 0;
      for (let i = 0; i < d.length; i += 4 * 997) { const v = d[i]; if (v < min) min = v; if (v > max) max = v; }
      return max - min;
    });
    expect(spread).toBeGreaterThan(40);
    // MJPEG is only the fallback.
    await expect(page.locator('img[src*="/mjpeg"]')).toHaveCount(0);
    const tap = page.waitForResponse((r) => r.url().includes(`/ios/${ios}/tap`), { timeout: 15_000 });
    const box = (await video.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.6);
    expect((await tap).status()).toBe(200);
    await page.screenshot({ path: 'test-results/ios-fast-preview.png' });
    await page.getByRole('button', { name: 'Release device' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Leave and release|Release/ }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test('@hardware iOS: preview, Inspector tree and VoiceOver state', async ({ pageAs }) => {
    test.skip(!ios, 'GUI_IOS_SERIAL not set');
    const page = await pageAs('admin');
    await page.goto(`/ios/${ios}`);
    await expect(page.getByRole('button', { name: 'Release device' })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Inspector', exact: true }).click();
    await page.getByRole('button', { name: /Refresh tree/ }).click();
    // Issue #2: WDA /source can take ~11 s; the provider limit is now 30 s.
    await expect(page.getByText('Tap an element to see its attributes')).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText('Action failed')).toHaveCount(0);
    await page.getByRole('button', { name: 'Accessibility', exact: true }).click();
    // Issue #3: the VoiceOver state is readable.
    await expect(page.getByRole('switch', { name: /VoiceOver/ })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Could not read the VoiceOver state')).toHaveCount(0);
    await page.getByRole('button', { name: 'Release device' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Leave and release|Release/ }).click();
    await expect(page).toHaveURL(/\/$/);
  });
});
