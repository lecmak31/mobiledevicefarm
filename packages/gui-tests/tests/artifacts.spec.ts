import { test, expect, open, expectNoPolish } from '../support/fixtures.js';

/**
 * Artifacts seeded by the global setup: one finished session with a logcat
 * artifact for the tester (E2E-GUI-PIXEL) and one for the admin (E2E-GUI-GALAXY).
 * Their files live on a provider that does not exist, which also exercises the
 * "file is gone" path of Download.
 */
test.describe('Artifacts', () => {
  test('tester sees only their own artifacts', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await open(page, '/artifacts');
    await expect(page.getByRole('heading', { level: 1, name: 'Session artifacts' })).toBeVisible();
    await page.getByRole('searchbox', { name: 'Search device or user' }).fill('E2E-GUI');
    await expect(page.getByText(new RegExp(env.devices.pixel)).first()).toBeVisible();
    await expect(page.getByText(new RegExp(env.devices.galaxy))).toHaveCount(0);
    await expect(page.getByRole('cell', { name: '321' })).toBeVisible(); // line count of the seeded logcat
  });

  test('admin sees everyone\'s artifacts; search, user filter and grouping work', async ({ pageAs, env }) => {
    const page = await pageAs('admin');
    await open(page, '/artifacts');
    const search = page.getByRole('searchbox', { name: 'Search device or user' });
    await search.fill('E2E-GUI');
    await expect(page.getByText(new RegExp(env.devices.pixel)).first()).toBeVisible();
    await expect(page.getByText(new RegExp(env.devices.galaxy)).first()).toBeVisible();

    await search.fill(env.devices.galaxy);
    await expect(page.getByText(new RegExp(env.devices.pixel))).toHaveCount(0);
    await expect(page.getByText(new RegExp(env.devices.galaxy)).first()).toBeVisible();

    await search.fill('E2E-GUI');
    await page.getByRole('combobox', { name: 'User' }).selectOption({ label: env.users.tester.name });
    await expect(page.getByText(new RegExp(env.devices.galaxy))).toHaveCount(0);
    await expect(page.getByText(new RegExp(env.devices.pixel)).first()).toBeVisible();
    await page.getByRole('combobox', { name: 'User' }).selectOption({ label: 'All' });

    for (const group of ['User', 'None', 'Session']) {
      await page.getByRole('combobox', { name: 'Group by' }).selectOption({ label: group });
      await expect(page.getByRole('cell', { name: '987' })).toBeVisible();
    }
    await page.getByRole('combobox', { name: 'Type' }).selectOption({ label: 'logcat' });
    await expect(page.getByRole('cell', { name: '987' })).toBeVisible();

    await search.fill('no-such-artifact-xyz');
    await expect(page.getByText('No artifacts match the filters.')).toBeVisible();
  });

  test('download of a file the provider no longer has shows a clear message', async ({ pageAs }) => {
    const page = await pageAs('tester');
    await open(page, '/artifacts');
    await page.getByRole('searchbox', { name: 'Search device or user' }).fill('E2E-GUI');
    await page.getByRole('row').filter({ hasText: '321' }).getByRole('button', { name: 'Download' }).click();
    await expect(page.getByText(/no longer on the provider|Could not|failed/i).first()).toBeVisible();
    await expectNoPolish(page, ['Pixel 8']);
  });
});
