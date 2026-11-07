import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test as base, expect, request as pwRequest, type Page, type BrowserContext, type APIRequestContext } from '@playwright/test';
import { AUTH_DIR, SETTINGS_SNAPSHOT } from './global-setup.js';
import { dbExec, runDb } from './db-cli.js';
import { pl } from '../../web/src/lib/i18n/pl.js';
import { en } from '../../web/src/lib/i18n/en.js';

export { expect };
export type Role = 'admin' | 'lead' | 'tester' | 'viewer';

export interface SuiteEnv {
  runId: string;
  teams: Record<'a' | 'b', { id: string; name: string }>;
  pools: Record<'shared' | 'b', { id: string; name: string }>;
  devices: Record<'pixel' | 'galaxy' | 'iphone' | 'teamB' | 'offline' | 'retired' | 'spare' | 'quarantine', string>;
  users: Record<Role | 'login' | 'forced', { id: string; email: string; name: string; password: string; role: string }>;
}

let cached: SuiteEnv | null = null;
export function suiteEnv(): SuiteEnv {
  cached ??= JSON.parse(readFileSync(path.join(AUTH_DIR, 'env.json'), 'utf8')) as SuiteEnv;
  return cached;
}

export const storageFor = (role: Role) => path.join(AUTH_DIR, `${role}.json`);

/** Minimal JSON client authenticated as a role (refresh cookie → access token). */
export interface Api {
  status(method: string, url: string, body?: unknown): Promise<number>;
  json<T = any>(method: string, url: string, body?: unknown): Promise<{ status: number; body: T }>;
}

async function apiAs(baseURL: string, role: Role): Promise<{ api: Api; ctx: APIRequestContext }> {
  const ctx = await pwRequest.newContext({ baseURL, storageState: storageFor(role) });
  const r = await ctx.post('/api/v1/auth/refresh');
  if (!r.ok()) throw new Error(`refresh as ${role} failed: ${r.status()}`);
  const { accessToken } = await r.json();
  const call = async (method: string, url: string, body?: unknown) =>
    ctx.fetch(`/api/v1${url}`, {
      method,
      headers: { Authorization: `Bearer ${accessToken}` },
      ...(body !== undefined ? { data: body } : {}),
    });
  return {
    ctx,
    api: {
      status: async (m, u, b) => (await call(m, u, b)).status(),
      json: async (m, u, b) => {
        const res = await call(m, u, b);
        const text = await res.text();
        return { status: res.status(), body: text ? JSON.parse(text) : null };
      },
    },
  };
}

interface Fixtures {
  /** A logged-in page for a role, in its own browser context. Uncaught page errors fail the test. */
  pageAs: (role: Role, opts?: { viewport?: { width: number; height: number } }) => Promise<Page>;
  apiAs: (role: Role) => Promise<Api>;
  env: SuiteEnv;
}

export const test = base.extend<Fixtures>({
  env: async ({}, use) => use(suiteEnv()),

  pageAs: async ({ browser, baseURL }, use, testInfo) => {
    const contexts: BrowserContext[] = [];
    const errors: string[] = [];
    await use(async (role, opts) => {
      const ctx = await browser.newContext({
        baseURL,
        storageState: storageFor(role),
        locale: 'en-US',
        viewport: opts?.viewport ?? { width: 1600, height: 1000 },
      });
      contexts.push(ctx);
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(`[${role}] ${page.url()}: ${e.message}`));
      return page;
    });
    for (const ctx of contexts) await ctx.close().catch(() => undefined);
    if (errors.length) {
      await testInfo.attach('page-errors', { body: errors.join('\n'), contentType: 'text/plain' });
      // A crash in React is a bug even when the assertions above happened to pass.
      expect(errors, 'uncaught errors in the page').toEqual([]);
    }
  },

  apiAs: async ({ baseURL }, use) => {
    const opened: APIRequestContext[] = [];
    await use(async (role) => {
      const { api, ctx } = await apiAs(baseURL!, role);
      opened.push(ctx);
      return api;
    });
    for (const c of opened) await c.dispose().catch(() => undefined);
  },
});

/**
 * Marks the current test as a KNOWN failure (an open bug). GUI_SHOW_KNOWN=1 turns
 * the marks off so the real failure reason of every known bug is visible — use it
 * to check that a known failure still fails for the RIGHT reason, or is fixed.
 */
export function knownBug(reason: string, condition = true) {
  test.fail(condition && process.env.GUI_SHOW_KNOWN !== '1', reason);
}

/** Opens a path and waits for the app shell (header nav) — the SPA has no network-idle moment. */
export async function open(page: Page, url: string) {
  await page.goto(url);
  await expect(page.getByRole('navigation')).toBeVisible();
}

/** Close any session a spec left on a fake device, so the next spec starts clean. */
export function endSessions(serial: string) {
  dbExec({ op: 'end-sessions', serial });
}

/**
 * Puts app_settings back exactly as the global setup found it (values, updated_at,
 * updated_by; rows the run added are deleted). Every spec that saves farm settings
 * calls this in afterEach — the FarmSettings form PATCHes EVERY key, not only the
 * changed one.
 */
export function restoreFarmSettings() {
  runDb(['settings-restore', SETTINGS_SNAPSHOT], 60_000);
}

/** Device-list rows narrowed to the suite's fake devices (real phones are never touched). */
export async function searchDevices(page: Page, term = 'E2E-GUI') {
  await page.getByRole('searchbox', { name: /Search model, serial, user/ }).fill(term);
}

export function deviceRow(page: Page, serial: string) {
  return page.getByRole('row').filter({ has: page.getByRole('cell', { name: serial, exact: true }) });
}

// ---------------------------------------------------------------------------
// i18n: no Polish in the EN UI
// ---------------------------------------------------------------------------

/**
 * Fragments of Polish UI strings that differ from English. Placeholders split a
 * value into fragments; short ones (≤ 10 chars) are dropped to avoid matching
 * data or shared words like "OK".
 */
const POLISH_FRAGMENTS: string[] = (() => {
  const out = new Set<string>();
  for (const key of Object.keys(en) as (keyof typeof en)[]) {
    const p = pl[key];
    if (!p || p === en[key]) continue;
    for (const frag of p.split(/\{[^}]+\}/)) {
      const f = frag.trim();
      if (f.length > 10) out.add(f);
    }
  }
  return [...out];
})();

const DIACRITIC_WORD = /[\p{L}\d-]*[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ][\p{L}\d-]*/gu;

/**
 * Asserts the visible page text contains no Polish UI string and no Polish word
 * outside `allowedData` (names of pools, teams, devices… that users typed).
 */
export async function expectNoPolish(page: Page, allowedData: string[] = [], opts: { diacritics?: boolean } = {}) {
  const text = await page.locator('body').innerText();
  const leakedUi = POLISH_FRAGMENTS.filter((f) => text.includes(f));
  let words: string[] = [];
  if (opts.diacritics !== false) {
    // Cut user data out first — adjacent spans can glue a name to the next word.
    let rest = text;
    for (const d of [...allowedData].filter((x) => x.trim()).sort((a, b) => b.length - a.length)) {
      rest = rest.split(d).join(' ');
    }
    words = [...new Set(rest.match(DIACRITIC_WORD) ?? [])];
  }
  expect({ url: page.url(), polishUiStrings: leakedUi, polishWords: words }).toEqual({
    url: page.url(),
    polishUiStrings: [],
    polishWords: [],
  });
}

/** User-entered names that may legitimately be Polish (pools, teams, devices, users). */
export async function farmDataNames(api: Api): Promise<string[]> {
  const names: string[] = [];
  const pools = await api.json('GET', '/pools');
  for (const p of pools.body?.pools ?? []) names.push(p.name, p.description ?? '');
  const teams = await api.json('GET', '/teams');
  for (const t of teams.body?.teams ?? []) names.push(t.name, t.description ?? '');
  const active = await api.json('GET', '/devices?limit=500');
  const retired = await api.json('GET', '/devices?limit=500&retired=true');
  for (const d of [...(active.body?.devices ?? []), ...(retired.body?.devices ?? [])]) {
    names.push(d.model ?? '', d.marketName ?? '', String(d.metadata?.customName ?? ''), ...(d.tags ?? []));
  }
  const users = await api.json('GET', '/users');
  for (const u of users.body?.users ?? []) names.push(u.name ?? '');
  const info = await api.json('GET', '/public/info');
  names.push(info.body?.announcement?.text ?? '');
  return names.filter(Boolean);
}
