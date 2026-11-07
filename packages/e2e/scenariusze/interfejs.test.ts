import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { WEB, api, farmUp } from '../harness.js';
import { setup, teardown, refreshPresence, type Environment } from '../fixtures.js';

/**
 * Whether the UI shows exactly what the API allows.
 *
 * Two mistakes are equally costly here. "Too much" is a tab or button that leads
 * straight into a denial message — the user loses time and trust in the tool.
 * "Too little" is a hidden feature the person is entitled to, so they go ask the
 * admin instead of just using it.
 *
 * Scenarios drive a real browser against a running farm, because only there can
 * you see what the user will REALLY see.
 */

let s: Environment;
let browser: Browser;

beforeAll(async () => {
  if (!(await farmUp())) {
    throw new Error('Farm not responding — run ./ops/farm.sh start');
  }
  s = await setup();
  browser = await chromium.launch({ channel: 'chrome' });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await teardown();
});

async function jako(email: string, password: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${WEB}/login`);
  // The login field accepts a name too, so it is `type="text"` — address it by id.
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.includes('login'), { timeout: 20_000 });
  return page;
}

async function tabs(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('nav a')].map((a) => (a.textContent || '').trim()).filter(Boolean)
  );
}

describe('Pasek nawigacji zgodny z rolą', () => {
  it('tester nie dostaje zakładek administratora', async () => {
    const page = await jako(s.accounts.testerA.email, s.accounts.testerA.password);
    const visible = await tabs(page);

    // A tab that leads to a denial is worse than no tab: it promises something
    // that isn't there and teaches the user to work around the UI.
    for (const forbidden of ['Użytkownicy', 'Users', 'Zespoły', 'Teams', 'Pule', 'Pools']) {
      expect(visible, `tester widzi zakładkę „${forbidden}"`).not.toContain(forbidden);
    }
    await page.context().close();
  });

  it('lider zespołu też nie zarządza kontami', async () => {
    // `team-lead` has `user:view` but not `user:manage` — an admin tab would
    // lead them to a screen where they can do nothing.
    const page = await jako(s.accounts.leadA.email, s.accounts.leadA.password);
    const visible = await tabs(page);
    for (const forbidden of ['Zespoły', 'Teams', 'Pule', 'Pools']) {
      expect(visible, `lider widzi zakładkę „${forbidden}"`).not.toContain(forbidden);
    }
    await page.context().close();
  });
});

describe('Lista urządzeń pokazuje to samo co API', () => {
  const cases = [
    { who: 'tester zespołu A', account: () => s.accounts.testerA },
    { who: 'tester zespołu B', account: () => s.accounts.testerB },
    { who: 'tester bez zespołu', account: () => s.accounts.testerWithoutTeam },
    { who: 'viewer zespołu A', account: () => s.accounts.viewerA },
  ];

  it.each(cases)('$who — ekran i API mówią to samo', async ({ account }) => {
    const k = account();
    const zApi = (await api('GET', '/devices?limit=200', { token: k.token })).body.devices
      .map((d: any) => d.serial)
      .filter((x: string) => x.startsWith('E2E-'))
      .sort();

    const page = await jako(k.email, k.password);
    await page.waitForTimeout(2500);
    const fromScreen = await page.evaluate(() =>
      [...document.querySelectorAll('td')]
        .map((td) => (td.textContent || '').trim())
        .filter((t) => t.startsWith('E2E-'))
        .sort()
    );

    expect(fromScreen, `${k.email}: ekran pokazuje co innego niż API`).toEqual(zApi);
    await page.context().close();
  });
});

describe('Rola bez sterowania', () => {
  it('viewer nie dostaje odnośnika do ekranu urządzenia', async () => {
    const page = await jako(s.accounts.viewerA.email, s.accounts.viewerA.password);
    await page.waitForTimeout(2500);

    const links = await page.evaluate(() =>
      [...document.querySelectorAll('a[href*="/devices/"]')].length
    );
    expect(links, 'viewer ma klikalne urządzenie mimo braku uprawnień').toBe(0);
    await page.context().close();
  });

  it('viewer widzi wyjaśnienie zamiast pustej listy', async () => {
    const page = await jako(s.accounts.viewerA.email, s.accounts.viewerA.password);
    const text = await page.evaluate(() => document.body.innerText);
    expect(text).toMatch(/not taking phones over|nie przejmować telefonów/i);
    await page.context().close();
  });
});

describe('Pulpit', () => {
  it('tester widzi liczby, ale nie ranking osób', async () => {
    // The ranking is colleagues' data; hardware numbers are work info. A panel
    // without permission should disappear, not blank out the whole dashboard.
    const page = await jako(s.accounts.testerA.email, s.accounts.testerA.password);
    await page.goto(`${WEB}/dashboard`);
    await page.waitForTimeout(3000);

    const text = await page.evaluate(() => document.body.innerText);
    expect(text, 'pulpit testera jest pusty').toMatch(/Total|Razem/);
    expect(text, 'tester widzi ranking osób').not.toMatch(/Top users|Najaktywniejsi/i);
    await page.context().close();
  });
});

describe('Przejęcie urządzenia od początku do końca', () => {
  it('tester przejmuje telefon i oddaje go', async () => {
    await refreshPresence(s.devices.ofTeamA);
    const token = s.accounts.testerA.token;

    const takeover = await api('POST', `/devices/${s.devices.ofTeamA}/control`, { token, body: {} });
    expect(takeover.status, JSON.stringify(takeover.body)).toBe(201);

    // During a session the phone is busy for everyone else.
    const colleague = await api('POST', `/devices/${s.devices.ofTeamA}/control`, {
      token: s.accounts.leadA.token,
      body: {},
    });
    expect(colleague.status).toBe(409);

    const release = await api('DELETE', `/devices/${s.devices.ofTeamA}/control`, { token });
    expect(release.status).toBe(200);

    // After release the phone returns to the pool instead of staying "busy" forever.
    const po = await api('GET', `/devices/${s.devices.ofTeamA}`, { token });
    expect(po.body.activeSession).toBeNull();
  });
});
