import { test, expect, open, type Role } from '../support/fixtures.js';

const ALL_TABS = [
  'Devices', 'Dashboard', 'Bookings', 'Users', 'Teams', 'Pools',
  'ADB keys', 'Artifacts', 'API tokens', 'Audit log', 'Feedback', 'Settings',
];
const ADMIN_ONLY = ['Users', 'Teams', 'Pools', 'Audit log', 'Feedback'];

async function navLabels(page: import('@playwright/test').Page) {
  return (await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link').allInnerTexts()).map((s) => s.trim());
}

test.describe('Header navigation follows the role', () => {
  test('admin sees every tab', async ({ pageAs }) => {
    const page = await pageAs('admin');
    await open(page, '/');
    expect(await navLabels(page)).toEqual(ALL_TABS);
    await expect(page.getByRole('banner')).toContainText('admin');
  });

  for (const role of ['tester', 'viewer', 'lead'] as Role[]) {
    test(`${role} gets no admin tabs`, async ({ pageAs }) => {
      const page = await pageAs(role);
      await open(page, '/');
      expect(await navLabels(page)).toEqual(ALL_TABS.filter((t) => !ADMIN_ONLY.includes(t)));
    });
  }

  test('navigating via the tabs reaches each screen', async ({ pageAs }) => {
    const page = await pageAs('admin');
    await open(page, '/');
    const headings: Record<string, string> = {
      Dashboard: 'Dashboard', Bookings: 'Device bookings', Users: 'User management',
      Teams: 'Team management', Pools: 'Device pool management', 'ADB keys': 'ADB keys',
      Artifacts: 'Session artifacts', 'API tokens': 'API tokens', 'Audit log': 'Usage log',
      Feedback: 'Session feedback', Settings: 'Farm settings', Devices: 'Devices',
    };
    for (const [tab, heading] of Object.entries(headings)) {
      await page.getByRole('navigation').getByRole('link', { name: tab, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    }
  });

  test('an unknown path falls back to the device list', async ({ pageAs }) => {
    const page = await pageAs('tester');
    await page.goto('/this/does/not/exist');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Devices' })).toBeVisible();
  });
});

test.describe('Header layout', () => {
  // Open issue #4 (nav clipped below ~1500 px) is fixed by the "More ▾" overflow
  // menu: tabs that do not fit move into it. These tests guard that fix.
  for (const width of [1024, 1280, 1440, 1600, 1920]) {
    test(`no tab is clipped and every tab is reachable at ${width}px`, async ({ pageAs }) => {
      const page = await pageAs('admin', { viewport: { width, height: 900 } });
      await open(page, '/');
      const nav = page.getByRole('navigation', { name: 'Main navigation' });
      // The priority+ nav re-measures after fonts and the version badge load
      // (ResizeObserver), so a frame or two of overflow right after load is
      // expected — the settled layout must not clip.
      await expect
        .poll(() => nav.evaluate((el) => el.scrollWidth - el.clientWidth), { message: 'nav is scrollable — some tabs are cut off' })
        .toBeLessThanOrEqual(1);
      await page.waitForTimeout(300);

      const box = (await nav.boundingBox())!;
      const inline: string[] = [];
      for (const link of await nav.getByRole('link').all()) {
        const b = (await link.boundingBox())!;
        const label = (await link.innerText()).trim();
        expect(b.x, `${label} starts outside the nav`).toBeGreaterThanOrEqual(box.x - 1);
        expect(b.x + b.width, `${label} is clipped`).toBeLessThanOrEqual(box.x + box.width + 1);
        inline.push(label);
      }
      const inMenu: string[] = [];
      const more = page.getByRole('button', { name: /^More/ });
      if (await more.isVisible()) {
        const mb = (await more.boundingBox())!;
        expect(mb.x + mb.width, 'More is off screen').toBeLessThanOrEqual(width);
        await more.click();
        await expect(more).toHaveAttribute('aria-expanded', 'true');
        inMenu.push(...(await page.getByRole('menuitem').allInnerTexts()).map((x) => x.trim()));
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menu')).toBeHidden();
      }
      expect([...inline, ...inMenu].sort(), 'every tab is reachable inline or under More').toEqual([...ALL_TABS].sort());
      expect(inline.filter((t) => inMenu.includes(t)), 'a tab is both inline and under More').toEqual([]);

      const logout = (await page.getByRole('button', { name: 'Log out' }).boundingBox())!;
      expect(logout.x + logout.width, 'Log out is off screen').toBeLessThanOrEqual(width);
    });
  }

  test('a tab under "More" opens its screen; More and the item are marked active', async ({ pageAs }) => {
    const page = await pageAs('admin', { viewport: { width: 1024, height: 900 } });
    await open(page, '/');
    const more = page.getByRole('button', { name: /^More/ });
    await more.click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Farm settings' })).toBeVisible();
    await expect(page.getByRole('menu')).toBeHidden(); // closes on navigation
    await expect(more).toHaveClass(/border-accent-content/);
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
    // A click outside closes the menu.
    await page.mouse.click(5, 850);
    await expect(page.getByRole('menu')).toBeHidden();
  });

  test('an inline active tab is marked with aria-current', async ({ pageAs }) => {
    const page = await pageAs('admin', { viewport: { width: 1920, height: 900 } });
    await open(page, '/bookings');
    await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Bookings' })).toHaveAttribute('aria-current', 'page');
  });
});

test.describe('Language and theme', () => {
  test('switching to Polish translates the shell and survives reload; back to English', async ({ pageAs }) => {
    const page = await pageAs('tester');
    await open(page, '/');
    await page.getByRole('combobox', { name: 'Language' }).selectOption('pl');
    await expect(page.getByRole('navigation').getByRole('link', { name: 'Urządzenia' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Wyloguj' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('navigation').getByRole('link', { name: 'Urządzenia' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', /pl/);

    await page.getByRole('combobox', { name: 'Język' }).selectOption('en');
    await expect(page.getByRole('navigation').getByRole('link', { name: 'Devices' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', /en/);
  });

  test('dark theme applies to the document and persists; light restores it', async ({ pageAs }) => {
    const page = await pageAs('tester');
    await open(page, '/');
    const bg = () => page.locator('div.min-h-screen').first().evaluate((el) => getComputedStyle(el).backgroundColor);
    const lightBg = await bg();

    await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect.poll(bg).not.toBe(lightBg);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.getByRole('combobox', { name: 'Theme' }).selectOption('light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect.poll(bg).toBe(lightBg);
  });

  test('"System" theme follows the OS colour scheme', async ({ pageAs }) => {
    const page = await pageAs('tester');
    await page.emulateMedia({ colorScheme: 'dark' });
    await open(page, '/');
    await page.getByRole('combobox', { name: 'Theme' }).selectOption('auto');
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);
    const dark = await page.locator('div.min-h-screen').first().evaluate((el) => getComputedStyle(el).backgroundColor);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect
      .poll(() => page.locator('div.min-h-screen').first().evaluate((el) => getComputedStyle(el).backgroundColor))
      .not.toBe(dark);
  });
});
