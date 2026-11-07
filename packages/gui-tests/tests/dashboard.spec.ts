import { test, expect, open, expectNoPolish, farmDataNames } from '../support/fixtures.js';

test.describe('Dashboard', () => {
  test('admin sees counters, fleet panels and the people ranking', async ({ pageAs }) => {
    const page = await pageAs('admin');
    await open(page, '/dashboard');
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    for (const h of ['Utilization now', 'Total usage', 'Fleet health', 'Fleet composition', 'Top devices', 'Top users']) {
      await expect(page.getByRole('heading', { name: h })).toBeVisible();
    }
    await expect(page.getByText('Total', { exact: true })).toBeVisible();
  });

  test('tester sees the numbers but not the people ranking', async ({ pageAs }) => {
    const page = await pageAs('tester');
    await open(page, '/dashboard');
    await expect(page.getByRole('heading', { name: 'Fleet health' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Top users' })).toHaveCount(0);
  });

  test('time range switch re-labels the session panels', async ({ pageAs }) => {
    const page = await pageAs('admin');
    await open(page, '/dashboard');
    const range = page.getByRole('combobox', { name: 'Time range' });
    for (const [value, label] of [['Today', 'Today'], ['Last 7 days', 'Last 7 days'], ['All time', 'All time'], ['Last 30 days', 'Last 30 days']]) {
      await range.selectOption({ label: value });
      await expect(page.getByRole('heading', { name: new RegExp(`Sessions · ${label}`) })).toBeVisible();
    }
  });

  test('counters for a tester only cover devices the tester can see', async ({ pageAs, apiAs }) => {
    const visible = (await (await apiAs('tester')).json('GET', '/devices?limit=500')).body.devices.length;
    const page = await pageAs('tester');
    await open(page, '/dashboard');
    const total = page.getByText('Total', { exact: true }).locator('xpath=following-sibling::*[1]');
    await expect(total).toHaveText(String(visible));
  });

  test('"Needs attention" does not show alerts for devices the tester cannot see', async ({ pageAs, apiAs, env }) => {
    const admin = await apiAs('admin');
    // Make the evaluator raise the alert for the pool-less, long-silent fake now.
    await admin.json('POST', '/alerts/refresh');
    await expect
      .poll(async () => (await admin.json('GET', '/alerts')).body.alerts.map((a: any) => a.serial), { timeout: 20_000 })
      .toContain(env.devices.quarantine);

    const testerAlerts = (await (await apiAs('tester')).json('GET', '/alerts')).body.alerts.map((a: any) => a.serial);
    const page = await pageAs('tester');
    await open(page, '/dashboard');
    await expect(page.getByRole('heading', { name: 'Fleet health' })).toBeVisible();
    expect.soft(testerAlerts, 'API leaks the alert').not.toContain(env.devices.quarantine);
    await expect(page.getByText(env.devices.quarantine)).toHaveCount(0);
  });

  test('iOS devices are not labelled "Android" in fleet composition and top devices', async ({ pageAs }) => {
    const page = await pageAs('admin');
    await open(page, '/dashboard');
    await page.getByRole('combobox', { name: 'Time range' }).selectOption({ label: 'All time' });
    await expect(page.getByRole('heading', { name: 'Fleet composition' })).toBeVisible();
    await expect(page.getByText(/Android 17\.5/)).toHaveCount(0);
  });

  test('dashboard is English in the EN UI', async ({ pageAs, apiAs }) => {
    const page = await pageAs('admin');
    await open(page, '/dashboard');
    await expect(page.getByRole('heading', { name: 'Fleet health' })).toBeVisible();
    await expectNoPolish(page, await farmDataNames(await apiAs('admin')));
  });
});
