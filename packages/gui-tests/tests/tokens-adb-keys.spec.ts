import { randomBytes } from 'node:crypto';
import { test, expect, open, expectNoPolish } from '../support/fixtures.js';

/** A structurally valid ADB public key (Android RSAPublicKey struct, 2048-bit). */
function fakeAdbKey(comment: string) {
  const words = 64;
  const struct = randomBytes(4 + 4 + words * 4 * 2 + 4);
  struct.writeUInt32LE(words, 0);
  return `${struct.toString('base64')} ${comment}`;
}

test.describe('API tokens', () => {
  test('create shows the secret once, the token works, revoke kills it', async ({ pageAs, baseURL, env, playwright }) => {
    const page = await pageAs('tester');
    const name = `e2e-gui-${env.runId} CI token`;
    await open(page, '/settings/tokens');
    await expect(page.getByRole('heading', { level: 1, name: 'API tokens' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create token' })).toBeDisabled();
    await page.getByRole('textbox', { name: 'Name' }).fill(name);
    await page.getByRole('combobox', { name: 'Valid for' }).selectOption({ label: '7 days' });
    await page.getByRole('button', { name: 'Create token' }).click();

    await expect(page.getByText('Copy the token now')).toBeVisible();
    const secret = (await page.locator('code, pre').filter({ hasText: /mdf_/ }).first().innerText()).match(/mdf_[A-Za-z0-9_-]+/)![0];
    // The token authenticates as this user.
    const req = await playwright.request.newContext({ baseURL });
    const me = await req.get('/api/v1/auth/me', { headers: { Authorization: `Bearer ${secret}` } });
    expect(me.status()).toBe(200);
    expect((await me.json()).user.email).toBe(env.users.tester.email);

    await page.getByRole('button', { name: 'I saved it' }).click();
    await expect(page.getByText('Copy the token now')).toBeHidden();
    const row = page.getByRole('row').filter({ hasText: name });
    await expect(row).toBeVisible();
    await expect(page.getByText(secret)).toHaveCount(0); // never shown again

    await row.getByRole('button', { name: 'Revoke' }).click();
    await expect(page.getByRole('dialog')).toContainText(`Revoke token ${name}?`);
    await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
    await expect(row).toHaveCount(0);
    expect((await req.get('/api/v1/auth/me', { headers: { Authorization: `Bearer ${secret}` } })).status()).toBe(401);
    await req.dispose();
  });

  test('viewer can open the tokens screen too (same permissions as the account)', async ({ pageAs }) => {
    const page = await pageAs('viewer');
    await open(page, '/settings/tokens');
    await expect(page.getByRole('button', { name: 'Create token' })).toBeVisible();
  });
});

test.describe('ADB keys', () => {
  test('add a key, see its fingerprint, remove it', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await open(page, '/settings/adb-keys');
    await expect(page.getByRole('heading', { level: 1, name: 'ADB keys' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add key' })).toBeDisabled();
    await page.getByRole('textbox', { name: 'Public key' }).fill(fakeAdbKey('gui@e2e'));
    await page.getByPlaceholder('e.g. work laptop').fill(`e2e-gui-${env.runId} laptop`);
    await page.getByRole('button', { name: 'Add key' }).click();
    const row = page.getByRole('row').filter({ hasText: `e2e-gui-${env.runId} laptop` });
    await expect(row).toBeVisible();
    await expect(row).toContainText(/([0-9a-f]{2}:){15}[0-9a-f]{2}/);

    await row.getByRole('button', { name: /Remove/ }).click();
    await expect(page.getByRole('dialog')).toContainText(/Remove key/);
    await page.getByRole('dialog').getByRole('button', { name: /Remove/ }).click();
    await expect(row).toHaveCount(0);
    await expect(page.getByText('You have no keys yet.')).toBeVisible();
  });

  test('text that is not base64 is refused with a readable message', async ({ pageAs }) => {
    const page = await pageAs('tester');
    await open(page, '/settings/adb-keys');
    await page.getByRole('textbox', { name: 'Public key' }).fill('!!! not a key !!!');
    await page.getByRole('button', { name: 'Add key' }).click();
    // Translated from the server's `invalid_adb_key` code (B2), not its raw English reason.
    await expect(page.locator('div.bg-danger-surface')).toContainText(/not a valid ADB public key/);
  });

  test('a short base64-looking string is refused with 400, not a server error', async ({ pageAs }) => {
    const page = await pageAs('tester');
    await open(page, '/settings/adb-keys');
    await page.getByRole('textbox', { name: 'Public key' }).fill('this is not a key');
    await page.getByRole('button', { name: 'Add key' }).click();
    const error = page.locator('div.bg-danger-surface');
    await expect(error).toBeVisible();
    await expect(error).not.toContainText('Internal Server Error');
  });

  test('adding the same key twice is refused in English', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await open(page, '/settings/adb-keys');
    const key = fakeAdbKey('dup@e2e');
    for (let i = 0; i < 2; i++) {
      await page.getByRole('textbox', { name: 'Public key' }).fill(key);
      await page.getByPlaceholder('e.g. work laptop').fill(`e2e-gui-${env.runId} dup`);
      await page.getByRole('button', { name: 'Add key' }).click();
      if (i === 0) await expect(page.getByRole('row').filter({ hasText: `e2e-gui-${env.runId} dup` })).toBeVisible();
    }
    await expect(page.locator('div.bg-danger-surface')).toBeVisible();
    await expectNoPolish(page);
  });
});
