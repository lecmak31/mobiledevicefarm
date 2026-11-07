import { test, expect, expectNoPolish } from '../support/fixtures.js';

/**
 * Real sign-in through the form (POST /auth/login). Kept to a handful of
 * attempts: in production the credential routes allow 10 per minute per IP.
 */
test.describe('Sign-in, sign-out and forced password change', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async ({ page }) => {
    // Fresh context: pin EN + light before the app reads localStorage.
    await page.addInitScript(() => {
      localStorage.setItem('mdf.language', 'en');
      localStorage.setItem('mdf.theme', 'light');
    });
  });

  test('protected pages redirect to the login form', async ({ page }) => {
    await page.goto('/admin/users');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByLabel('Name or e-mail')).toBeVisible();
    await expectNoPolish(page);
  });

  test('wrong password is rejected with a readable message', async ({ page, env }) => {
    await page.goto('/login');
    await page.getByLabel('Name or e-mail').fill(env.users.login.email);
    await page.locator('#login-password').fill('definitely-not-the-password-1');
    await page.getByRole('button', { name: 'Sign in' }).click();
    const alert = page.getByRole('alert').or(page.locator('.text-danger-content')).first();
    await expect(alert).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    await expectNoPolish(page);
  });

  test('a tester signs in with e-mail, lands on Devices, and signs out', async ({ page, env }) => {
    await page.goto('/login');
    await page.getByLabel('Name or e-mail').fill(env.users.login.email);
    await page.locator('#login-password').fill(env.users.login.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Devices', level: 1 })).toBeVisible();
    await expect(page.getByRole('banner')).toContainText(env.users.login.name);

    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    // The refresh cookie is gone: reloading a protected page does not restore the session.
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('an account with a forced change must set its own password first', async ({ page, env }) => {
    const u = env.users.forced;
    await page.goto('/login');
    await page.getByLabel('Name or e-mail').fill(u.name); // the name works as login too
    await page.locator('#login-password').fill(u.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page).toHaveURL(/\/change-password$/);
    await expect(page.getByRole('heading', { name: 'Set your own password' })).toBeVisible();
    // Other screens stay locked until the password is changed.
    await page.goto('/bookings');
    await expect(page).toHaveURL(/\/change-password$/);

    const next = `${u.password}-Nowe2026`;
    await page.locator('#haslo-1').fill(u.password);
    await page.locator('#haslo-2').fill(next);
    await page.locator('#haslo-3').fill(`${next}x`);
    await expect(page.getByText('Passwords do not match.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change password' })).toBeDisabled();
    await page.locator('#haslo-3').fill(next);
    await page.getByRole('button', { name: 'Change password' }).click();

    await expect(page.getByRole('heading', { name: 'Devices', level: 1 })).toBeVisible();
    await expectNoPolish(page, [u.name]);
  });
});
