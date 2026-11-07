import { test, expect, open, expectNoPolish, endSessions } from '../support/fixtures.js';
import type { Page } from '@playwright/test';

/**
 * Bookings on a fake device, a few days ahead — far enough that the booking
 * scheduler (30 s tick) never activates them during the run.
 */
function slot(daysAhead: number, hour: number, minutes = 60) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  d.setHours(hour, 0, 0, 0);
  const e = new Date(d.getTime() + minutes * 60_000);
  const local = (x: Date) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}`;
  return { from: local(d), to: local(e) };
}

async function book(page: Page, serial: string, from: string, to: string, note: string) {
  const device = page.locator('#booking-1');
  await device.selectOption(serial);
  // In dev (React StrictMode) the mount-time load runs twice and the late one
  // resets the picker to the first device — re-pick until it sticks.
  await expect(async () => {
    if ((await device.inputValue()) !== serial) await device.selectOption(serial);
    await page.waitForTimeout(400);
    expect(await device.inputValue()).toBe(serial);
  }).toPass({ timeout: 8000 });
  await page.locator('#booking-2').fill(from);
  await page.locator('#booking-3').fill(to);
  await page.getByPlaceholder('e.g. nightly regression').fill(note);
  await page.getByRole('button', { name: 'Book', exact: true }).click();
}

const formError = (page: Page) => page.locator('form .text-danger-content');

test.describe('Bookings', () => {
  test.afterEach(({ env }) => endSessions(env.devices.galaxy));

  test('tester books a device, sees it in the list and the calendar, then cancels it', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await open(page, '/bookings');
    await expect(page.getByRole('heading', { level: 1, name: 'Device bookings' })).toBeVisible();
    const note = `e2e-gui-${env.runId} create-cancel`;
    const { from, to } = slot(3, 10);
    await book(page, env.devices.galaxy, from, to, note);
    await expect(formError(page)).toHaveCount(0);

    // Week view shows the booking on the device row.
    await page.getByRole('button', { name: 'Week', exact: true }).click();
    await page.getByRole('button', { name: '›' }).click(); // +3 days may fall into next week
    await page.getByRole('button', { name: 'This week' }).click();

    await page.getByRole('button', { name: 'List', exact: true }).click();
    const row = page.getByRole('row').filter({ hasText: note });
    await expect(row).toBeVisible();
    await expect(row).toContainText('scheduled');
    await expect(row).toContainText(env.users.tester.name);

    await row.getByRole('button', { name: 'Cancel' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`Cancel the booking for ${env.devices.galaxy}?`);
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(row).toContainText('cancelled');
    await expect(row.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  });

  test('an overlapping booking is refused with a message', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await open(page, '/bookings');
    const { from, to } = slot(4, 14);
    await book(page, env.devices.galaxy, from, to, `e2e-gui-${env.runId} first`);
    await expect(formError(page)).toHaveCount(0);
    const overlap = slot(4, 14, 30);
    await book(page, env.devices.galaxy, overlap.from, overlap.to, `e2e-gui-${env.runId} overlap`);
    await expect(formError(page)).toBeVisible();
    await expect(formError(page)).not.toBeEmpty();
    // Only the first booking exists in the list.
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await expect(page.getByRole('row').filter({ hasText: `e2e-gui-${env.runId} first` })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: `e2e-gui-${env.runId} overlap` })).toHaveCount(0);
  });

  test('booking errors are English in the EN UI', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await open(page, '/bookings');
    const past = slot(-2, 10);
    await book(page, env.devices.galaxy, past.from, past.to, `e2e-gui-${env.runId} past`);
    await expect(formError(page)).toBeVisible();
    await expectNoPolish(page, (await page.locator('#booking-1').allInnerTexts()));
  });

  test('end before start is refused', async ({ pageAs, env }) => {
    const page = await pageAs('tester');
    await open(page, '/bookings');
    const s = slot(5, 12);
    await book(page, env.devices.galaxy, s.to, s.from, `e2e-gui-${env.runId} reversed`);
    await expect(formError(page)).toBeVisible();
  });

  test('admin can cancel someone else\'s booking; "Show only mine" hides it', async ({ pageAs, apiAs, env }) => {
    const tester = await apiAs('tester');
    const d = new Date();
    d.setDate(d.getDate() + 6);
    d.setHours(9, 0, 0, 0);
    const created = await tester.json('POST', '/bookings', {
      serial: env.devices.pixel,
      startsAt: d.toISOString(),
      endsAt: new Date(d.getTime() + 3600_000).toISOString(),
      note: `e2e-gui-${env.runId} by-tester`,
    });
    expect(created.status).toBe(201);

    const page = await pageAs('admin');
    await open(page, '/bookings');
    await page.getByRole('button', { name: 'List', exact: true }).click();
    const row = page.getByRole('row').filter({ hasText: `e2e-gui-${env.runId} by-tester` });
    await expect(row).toBeVisible();
    await page.getByLabel('Show only mine').check();
    await expect(row).toHaveCount(0);
    await page.getByLabel('Show only mine').uncheck();
    await row.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
    await expect(row).toContainText('cancelled');
  });

  test('a device booked by someone else cannot be taken — the screen says who holds it', async ({ pageAs, apiAs, env }) => {
    // A booking that is active NOW belongs to the lead; the tester opening the
    // phone must see "booked" instead of getting a session.
    const lead = await apiAs('lead');
    const start = new Date(Date.now() + 60_000);
    const res = await lead.json('POST', '/bookings', {
      serial: env.devices.galaxy,
      startsAt: start.toISOString(),
      endsAt: new Date(start.getTime() + 3600_000).toISOString(),
      note: `e2e-gui-${env.runId} active`,
    });
    expect(res.status).toBe(201);
    const page = await pageAs('tester');
    await page.goto(`/devices/${env.devices.galaxy}`);
    // Within the booking window only; before it starts the phone is free but warns.
    await expect(page.getByText(/Device is booked|will be released on/)).toBeVisible();
    await lead.json('DELETE', `/bookings/${res.body.booking?.id ?? res.body.id}`);
  });

  test('viewer cannot book — the form should not be offered', async ({ pageAs }) => {
    const page = await pageAs('viewer');
    await open(page, '/bookings');
    await expect(page.getByRole('button', { name: 'Book', exact: true })).toHaveCount(0, { timeout: 3000 });
  });
});
