import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, farmUp } from '../harness.js';
import { setup, teardown, type Environment } from '../fixtures.js';

/**
 * Who sees which phones.
 *
 * This is the core of farm security: a device shows everything on its screen,
 * including the login details of whoever is working on it. The rule: a pool with
 * no team is shared, a team pool is private, and a phone with no pool is seen
 * only by the admin. This file checks it on a live farm, role by role.
 */

let s: Environment;

beforeAll(async () => {
  if (!(await farmUp())) {
    throw new Error('Farm not responding — run ./ops/farm.sh start');
  }
  s = await setup();
}, 120_000);

afterAll(async () => {
  await teardown();
});

async function visibleSerials(token: string): Promise<string[]> {
  const res = await api('GET', '/devices?limit=200', { token });
  expect(res.status).toBe(200);
  return res.body.devices
    .map((d: any) => d.serial)
    .filter((serial: string) => serial.startsWith('E2E-'))
    .sort();
}

describe('Device visibility', () => {
  it('admin sees everything, including quarantine', async () => {
    // The admin is responsible for the hardware, so a freshly plugged-in phone
    // (still without a pool) must be visible to them - otherwise they'd have no
    // way to assign it.
    expect(await visibleSerials(s.admin)).toEqual([
      'E2E-BEZ-PULI',
      'E2E-WSPOLNE',
      'E2E-ZESPOL-A',
      'E2E-ZESPOL-B',
    ]);
  });

  const cases = [
    {
      who: 'tester without a team',
      account: () => s.accounts.testerWithoutTeam,
      expected: ['E2E-WSPOLNE'],
      why: 'has access to the shared pool only',
    },
    {
      who: 'team A tester',
      account: () => s.accounts.testerA,
      expected: ['E2E-WSPOLNE', 'E2E-ZESPOL-A'],
      why: 'shared plus their own team pool',
    },
    {
      who: 'team B tester',
      account: () => s.accounts.testerB,
      expected: ['E2E-WSPOLNE', 'E2E-ZESPOL-B'],
      why: 'does not see team A phones',
    },
    {
      who: 'team A viewer',
      account: () => s.accounts.viewerA,
      expected: ['E2E-WSPOLNE', 'E2E-ZESPOL-A'],
      why: 'role changes what is allowed, not visibility',
    },
    {
      who: 'team A lead',
      account: () => s.accounts.leadA,
      expected: ['E2E-WSPOLNE', 'E2E-ZESPOL-A'],
      why: 'a lead is not an admin - does not see other pools',
    },
  ];

  it.each(cases)('$who sees $expected ($why)', async ({ account, expected }) => {
    expect(await visibleSerials(account().token)).toEqual(expected);
  });

  it('nobody but the admin sees a phone without a pool', async () => {
    // A freshly plugged-in phone may be someone else's, private, or still being
    // prepared - it must not become available to the company just by plugging
    // in a cable.
    for (const account of Object.values(s.accounts)) {
      expect(
        await visibleSerials(account.token),
        `${account.email} widzi telefon w kwarantannie`
      ).not.toContain('E2E-BEZ-PULI');
    }
  });
});

describe('Access to a single device', () => {
  it('another team\'s phone is 404, not 403', async () => {
    // Distinguishing "doesn't exist" from "exists, but not for you" would reveal
    // the contents of someone else's rack.
    const res = await api('GET', `/devices/${s.devices.ofTeamB}`, {
      token: s.accounts.testerA.token,
    });
    expect(res.status).toBe(404);
  });

  it('own team phone is accessible', async () => {
    const res = await api('GET', `/devices/${s.devices.ofTeamA}`, {
      token: s.accounts.testerA.token,
    });
    expect(res.status).toBe(200);
  });

  const routesWithSerial = [
    { method: 'POST', path: '/control', description: 'takeover' },
    { method: 'DELETE', path: '/control', description: 'release' },
    { method: 'POST', path: '/keyevent', description: 'key event' },
    { method: 'POST', path: '/stream-ticket', description: 'stream ticket' },
    { method: 'POST', path: '/shell', description: 'shell' },
    { method: 'GET', path: '/info', description: 'info' },
  ];

  it.each(routesWithSerial)(
    'another team\'s phone cannot be touched via $description',
    async ({ method, path }) => {
      // The visibility guard covers every route with a serial, including those
      // that don't read a DB row but call the provider.
      const res = await api(method, `/devices/${s.devices.ofTeamB}${path}`, {
        token: s.accounts.testerA.token,
        body: {},
      });
      expect(res.status, `${method} ${path} przepuściło cudze urządzenie`).toBe(404);
    }
  );
});

describe('Statistics do not leak out of scope', () => {
  it('analytics shows only own devices', async () => {
    const res = await api('GET', '/analytics/top-devices', { token: s.accounts.testerA.token });
    if (res.status === 403) return; // role with no analytics access - also fine

    const serials = JSON.stringify(res.body);
    expect(serials).not.toContain(s.devices.ofTeamB);
  });

  it('alerts do not reveal other teams\' phones', async () => {
    const res = await api('GET', '/alerts', { token: s.accounts.testerA.token });
    expect(res.status).toBe(200);
    const content = JSON.stringify(res.body);
    expect(content).not.toContain(s.devices.ofTeamB);
    expect(content).not.toContain(s.devices.withoutPool);
  });
});

describe('Routes outside the device list keep the scope too', () => {
  it('cannot book a phone you cannot see', async () => {
    // Booking is a separate route, so it could bypass the visibility guard - and
    // booking someone else's phone is a future takeover of it.
    const start = new Date(Date.now() + 3600_000).toISOString();
    const end = new Date(Date.now() + 7200_000).toISOString();

    const res = await api('POST', '/bookings', {
      token: s.accounts.testerA.token,
      body: { serial: s.devices.ofTeamB, startsAt: start, endsAt: end },
    });

    expect([403, 404]).toContain(res.status);
  });

  it('another user\'s session artifact cannot be downloaded', async () => {
    // A session log carries everything that happened on the phone - including
    // what a stranger typed.
    const foreign = await api('GET', '/artifacts', { token: s.admin });
    const stranger = foreign.body.artifacts?.[0];
    if (!stranger) return; // no artifacts on the farm - nothing to check

    const res = await api('GET', `/artifacts/${stranger.id}/download`, {
      token: s.accounts.testerA.token,
    });
    expect(res.status).toBe(404);
  });

  it('account list does not go beyond what the role may see', async () => {
    const res = await api('GET', '/users', { token: s.accounts.leadA.token });
    if (res.status !== 200) return; // role with no access - fine

    // A lead sees people but has no right to learn their passwords or tokens.
    const content = JSON.stringify(res.body);
    expect(content).not.toMatch(/passwordHash|password_hash|tokenHash/i);
  });
});
