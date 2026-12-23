import { test, expect, open, expectNoPolish, farmDataNames, restoreFarmSettings } from '../support/fixtures.js';

const isoDay = (offsetDays: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

test.describe('Audit log', () => {
  test('filters by person, event type and date range', async ({ pageAs, apiAs, env }) => {
    // Produce known events for the tester: API token created and revoked.
    const tester = await apiAs('tester');
    const created = await tester.json('POST', '/user/tokens', { title: `e2e-gui-${env.runId} audit`, expiresInDays: 7 });
    expect(created.status).toBe(201);
    const id = created.body.token?.id ?? created.body.id;
    expect((await tester.json('DELETE', `/user/tokens/${id}`)).status).toBe(200);

    const page = await pageAs('admin');
    await open(page, '/audit');
    await expect(page.getByRole('heading', { level: 1, name: 'Usage log' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Person (email)' }).fill(env.users.tester.email);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    // The filter takes the e-mail; the "Who" column shows the account name.
    const rows = page.getByRole('row').filter({ hasText: env.users.tester.name });
    await expect(rows.filter({ hasText: 'API token created' }).first()).toBeVisible();
    await expect(rows.filter({ hasText: 'API token revoked' }).first()).toBeVisible();
    // Nobody else's rows under this filter.
    const others = await page.getByRole('row').filter({ hasNotText: env.users.tester.name }).count();
    expect(others).toBe(1); // header row only

    const action = page.getByRole('combobox', { name: 'Event type' });
    await action.selectOption({ label: 'API token revoked' });
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(rows.filter({ hasText: 'API token revoked' }).first()).toBeVisible();
    await expect(rows.filter({ hasText: 'API token created' })).toHaveCount(0);

    await page.getByRole('textbox', { name: 'From' }).fill(isoDay(1));
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByText('No events for these filters.')).toBeVisible();
  });

  test('filter by device serial shows only that device', async ({ pageAs, apiAs, env }) => {
    const tester = await apiAs('tester');
    await tester.json('POST', `/devices/${env.devices.galaxy}/control`, {});
    await tester.json('DELETE', `/devices/${env.devices.galaxy}/control`);
    const page = await pageAs('admin');
    await open(page, '/audit');
    await page.getByRole('textbox', { name: 'Serial number' }).fill(env.devices.galaxy);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Device acquired' }).first()).toBeVisible();
    const body = page.getByRole('rowgroup').nth(1);
    for (const text of await body.getByRole('row').allInnerTexts()) expect(text).toContain(env.devices.galaxy);
  });

  test('"Show technical requests" toggles', async ({ pageAs }) => {
    const page = await pageAs('admin');
    await open(page, '/audit');
    const box = page.getByRole('checkbox', { name: 'Show technical requests' });
    await box.check();
    await expect(box).toBeChecked();
    await box.uncheck();
    await expect(box).not.toBeChecked();
  });
});

test.describe('Session feedback', () => {
  test('admin finds the seeded feedback, filters it and marks it reviewed and back', async ({ pageAs, env }) => {
    const page = await pageAs('admin');
    await open(page, '/feedback');
    await expect(page.getByRole('heading', { level: 1, name: 'Session feedback' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Serial number' }).fill(env.devices.pixel);
    await page.getByRole('combobox', { name: 'Rating' }).selectOption({ label: '★★' });
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const row = page.getByRole('row').filter({ hasText: `e2e-gui-${env.runId} feedback` });
    await expect(row).toBeVisible();
    await expect(row).toContainText(env.users.tester.name);

    await row.getByRole('button', { name: 'New' }).click();
    await expect(row.getByRole('button', { name: 'Reviewed' })).toBeVisible();
    await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'New' });
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(row).toHaveCount(0);
    await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Reviewed' });
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await row.getByRole('button', { name: 'Reviewed' }).click();
    await expect(row.getByRole('button', { name: 'New' })).toBeVisible();

    await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Any status' });
    await page.getByRole('combobox', { name: 'Rating' }).selectOption({ label: '★★★★★' });
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(row).toHaveCount(0);
  });
});

test.describe('Farm settings', () => {
  // The form saves every key, so the PATCH below alone would leave rows behind.
  test.afterEach(() => restoreFarmSettings());

  test('every section renders; a change is saved, survives reload, and is restored', async ({ pageAs, apiAs }) => {
    const admin = await apiAs('admin');
    const original = String((await admin.json('GET', '/settings')).body.settings['apps.openUrlDefault'] ?? '');
    const page = await pageAs('admin');
    await open(page, '/settings/farm');
    for (const section of ['Announcement', 'Accounts', 'Artifacts', 'Alerts', 'Cleanup', 'Interface']) {
      await page.getByRole('button', { name: new RegExp(`^${section}`) }).click();
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
    }
    const field = page.locator('#apps-open-url');
    await expect(field).toHaveValue(original);
    const marker = `https://e2e-gui.invalid/${Date.now()}`;
    try {
      await field.fill(marker);
      // Unsaved marker on the section tab.
      await expect(page.getByRole('button', { name: /^Interface/ }).locator('span[title="This section has unsaved changes"]')).toBeVisible();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByText('Settings saved.')).toBeVisible();
      await expect.poll(async () => (await admin.json('GET', '/settings')).body.settings['apps.openUrlDefault']).toBe(marker);
      await page.reload();
      await page.getByRole('button', { name: /^Interface/ }).click();
      await expect(page.locator('#apps-open-url')).toHaveValue(marker);
    } finally {
      // Farm-wide setting: always put the original back.
      expect((await admin.json('PATCH', '/settings', { 'apps.openUrlDefault': original })).status).toBe(200);
    }
  });

  test('tester sees the settings read-only', async ({ pageAs }) => {
    const page = await pageAs('tester');
    await open(page, '/settings/farm');
    await expect(page.getByText('Only an administrator can change these.')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Severity' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  });

  test('settings, audit and feedback screens are English', async ({ pageAs, apiAs }) => {
    const page = await pageAs('admin');
    const data = await farmDataNames(await apiAs('admin'));
    for (const url of ['/settings/farm', '/feedback']) {
      await open(page, url);
      await page.waitForTimeout(800);
      await expectNoPolish(page, data);
    }
    // The audit log shows raw details users and the server produced - UI strings only.
    await open(page, '/audit');
    await page.waitForTimeout(800);
    await expectNoPolish(page, data, { diacritics: false });
  });
});
