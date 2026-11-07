import { randomBytes } from 'node:crypto';
import { test, expect, open, expectNoPolish } from '../support/fixtures.js';
import type { Page } from '@playwright/test';

/**
 * Admin CRUD through the screens. Everything created here is prefixed
 * e2e-gui-<run>- and only rows carrying that prefix are ever clicked — the real
 * accounts (incl. the super-admin) are listed on the same screen.
 */
const userRow = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text });

test.describe('Admin — users', () => {
  test('create, change role and team, deactivate/activate, reset code, set password, delete', async ({ pageAs, apiAs, env }) => {
    const page = await pageAs('admin');
    const name = `e2e-gui-${env.runId}-ui-user`;
    const email = `${name}@example.com`;
    await open(page, '/admin/users');
    await expect(page.getByRole('heading', { level: 1, name: 'User management' })).toBeVisible();

    await page.getByRole('textbox', { name: 'Email' }).fill(email);
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
    await page.getByRole('textbox', { name: 'Temporary password' }).fill(`Tmp-${randomBytes(9).toString('base64url')}`);
    await page.getByRole('combobox', { name: 'Role', exact: true }).selectOption('tester');
    await page.getByRole('combobox', { name: 'Team', exact: true }).selectOption({ label: env.teams.a.name });
    await page.getByRole('button', { name: 'Add user' }).click();
    await expect(page.getByText(`Created account ${email}`)).toBeVisible();

    await page.getByRole('searchbox', { name: /Search by/ }).fill(name);
    const row = userRow(page, email);
    await expect(row).toHaveCount(1);
    await expect(row.getByRole('combobox', { name: `Role: ${name}` })).toHaveValue('tester');
    await expect(row.getByRole('combobox', { name: `Team: ${name}` })).toHaveValue(env.teams.a.id);

    const admin = await apiAs('admin');
    const apiUser = async () => (await admin.json('GET', '/users')).body.users.find((u: any) => u.email === email);
    expect((await apiUser()).role).toBe('tester');

    await row.getByRole('combobox', { name: `Role: ${name}` }).selectOption('viewer');
    await expect.poll(async () => (await apiUser()).role).toBe('viewer');
    await row.getByRole('combobox', { name: `Team: ${name}` }).selectOption({ label: env.teams.b.name });
    await expect.poll(async () => (await apiUser()).teamId).toBe(env.teams.b.id);

    await row.getByRole('button', { name: 'Deactivate' }).click();
    await expect(row).toContainText('Inactive');
    await row.getByRole('button', { name: 'Activate' }).click();
    await expect(row).toContainText('Active');

    await row.getByRole('button', { name: 'Generate reset code' }).click();
    const codeDialog = page.getByRole('dialog', { name: `Reset code for ${name}` });
    await expect(codeDialog).toBeVisible();
    await codeDialog.getByRole('button', { name: /Close|Done|OK/ }).first().click();
    await expect(codeDialog).toBeHidden();

    await row.getByRole('button', { name: 'Set password' }).click();
    const pwDialog = page.getByRole('dialog', { name: `New password for ${name}` });
    await expect(pwDialog).toBeVisible();
    await pwDialog.locator('input').first().fill(`Set-${randomBytes(9).toString('base64url')}`);
    // The result is reported with a native alert().
    page.once('dialog', (d) => d.accept());
    await pwDialog.getByRole('button', { name: /Save|Set password/ }).click();
    await expect(pwDialog).toBeHidden();

    await row.getByRole('button', { name: 'Delete' }).click();
    const confirm = page.getByRole('dialog');
    await expect(confirm).toContainText(`Delete the account ${name}?`);
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(row).toHaveCount(0);
    expect(await apiUser()).toBeUndefined();
  });

  test('roles reference expands', async ({ pageAs }) => {
    const page = await pageAs('admin');
    await open(page, '/admin/users');
    await page.getByRole('button', { name: /What each role can do/ }).click();
    await expect(page.getByText('List view only. CANNOT take over or control a phone.')).toBeVisible();
  });

  test('a taken name is refused with an English message', async ({ pageAs, env }) => {
    const page = await pageAs('admin');
    await open(page, '/admin/users');
    await page.getByRole('textbox', { name: 'Email' }).fill(`e2e-gui-${env.runId}-dup@example.com`);
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(env.users.tester.name);
    await page.getByRole('textbox', { name: 'Temporary password' }).fill(`Tmp-${randomBytes(9).toString('base64url')}`);
    await page.getByRole('button', { name: 'Add user' }).click();
    await expect(page.locator('form .text-danger-content, form [role="alert"], .text-danger-content').first()).toBeVisible();
    await expect(page.getByText(`Created account`)).toHaveCount(0);
    await expectNoPolish(page, [], { diacritics: true });
  });

  test('non-admins cannot use the user management screen', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await page.goto('/admin/users');
    await expect(page.getByRole('navigation')).toBeVisible();
    // Either redirected away or shown nothing to manage — never someone's account row.
    await expect(page.getByText(env.users.admin.email)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add user' })).toHaveCount(0);
  });
});

test.describe('Admin — teams', () => {
  test('create, edit and delete a team', async ({ pageAs, env }) => {
    const page = await pageAs('admin');
    const name = `e2e-gui-${env.runId}-ui-team`;
    await open(page, '/admin/teams');
    await expect(page.getByRole('button', { name: 'Create team' })).toBeDisabled();
    await page.getByPlaceholder('Team name').fill(name);
    await page.getByPlaceholder(/^Description/).fill('created by the GUI suite');
    await page.getByRole('button', { name: 'Create team' }).click();
    const row = page.getByRole('row').filter({ hasText: name });
    await expect(row).toContainText('created by the GUI suite');

    await row.getByRole('button', { name: 'Edit' }).click();
    const editing = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Save' }) });
    await editing.getByRole('textbox').first().fill(`${name}-renamed`);
    await editing.getByRole('button', { name: 'Save' }).click();
    const renamed = page.getByRole('row').filter({ hasText: `${name}-renamed` });
    await expect(renamed).toBeVisible();

    await renamed.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('dialog')).toContainText('Delete this team?');
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(renamed).toHaveCount(0);
  });
});

test.describe('Admin — pools', () => {
  test('create a team pool, assign and remove a device, switch it to common, delete it', async ({ pageAs, apiAs, env }) => {
    const page = await pageAs('admin');
    const name = `e2e-gui-${env.runId}-ui-pool`;
    await open(page, '/admin/pools');
    await page.getByPlaceholder('Pool name').fill(name);
    await page.getByPlaceholder('Description').fill('GUI suite pool');
    await page.locator('form select').selectOption({ label: env.teams.a.name });
    await page.getByRole('button', { name: 'Create pool' }).click();

    const header = page.getByText(name, { exact: true });
    await expect(header).toBeVisible();
    await header.click(); // expand
    const select = page.getByRole('combobox').filter({ has: page.getByRole('option', { name: 'Select device to add…' }) });
    await select.selectOption(env.devices.spare);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const admin = await apiAs('admin');
    const poolOfSpare = async () =>
      (await admin.json('GET', `/devices/${env.devices.spare}`)).body.device?.poolId ?? null;
    await expect.poll(poolOfSpare).not.toBeNull();
    await expect(page.getByText(env.devices.spare)).toBeVisible();
    await expect(page.getByText('— only this team sees phones from this pool')).toBeVisible();

    // Team pool → common pool.
    await page.getByRole('combobox', { name: /^Team:/ }).selectOption({ label: 'No team' });
    await expect(page.getByText('— common pool, everyone sees these phones')).toBeVisible();

    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.getByText('No devices in this pool')).toBeVisible();
    await expect.poll(poolOfSpare).toBeNull();

    const poolBox = page.locator('div.rounded-xl').filter({ has: page.getByText(name, { exact: true }) });
    await poolBox.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('dialog')).toContainText('Delete this pool?');
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText(name, { exact: true })).toHaveCount(0);
  });
});
