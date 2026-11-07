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

describe('Widoczność urządzeń', () => {
  it('administrator widzi wszystko, łącznie z kwarantanną', async () => {
    // The admin is responsible for the hardware, so a freshly plugged-in phone
    // (still without a pool) must be visible to them — otherwise they'd have no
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
      who: 'tester bez zespołu',
      account: () => s.accounts.testerWithoutTeam,
      expected: ['E2E-WSPOLNE'],
      why: 'ma dostęp wyłącznie do puli wspólnej',
    },
    {
      who: 'tester zespołu A',
      account: () => s.accounts.testerA,
      expected: ['E2E-WSPOLNE', 'E2E-ZESPOL-A'],
      why: 'wspólna plus pula własnego zespołu',
    },
    {
      who: 'tester zespołu B',
      account: () => s.accounts.testerB,
      expected: ['E2E-WSPOLNE', 'E2E-ZESPOL-B'],
      why: 'nie widzi telefonów zespołu A',
    },
    {
      who: 'viewer zespołu A',
      account: () => s.accounts.viewerA,
      expected: ['E2E-WSPOLNE', 'E2E-ZESPOL-A'],
      why: 'rola nie zmienia widoczności, tylko to, co wolno zrobić',
    },
    {
      who: 'lider zespołu A',
      account: () => s.accounts.leadA,
      expected: ['E2E-WSPOLNE', 'E2E-ZESPOL-A'],
      why: 'lider nie jest administratorem — nie widzi cudzych pul',
    },
  ];

  it.each(cases)('$who widzi $expected ($why)', async ({ account, expected }) => {
    expect(await visibleSerials(account().token)).toEqual(expected);
  });

  it('nikt poza administratorem nie widzi telefonu bez puli', async () => {
    // A freshly plugged-in phone may be someone else's, private, or still being
    // prepared — it must not become available to the company just by plugging
    // in a cable.
    for (const account of Object.values(s.accounts)) {
      expect(
        await visibleSerials(account.token),
        `${account.email} widzi telefon w kwarantannie`
      ).not.toContain('E2E-BEZ-PULI');
    }
  });
});

describe('Dostęp do pojedynczego urządzenia', () => {
  it('cudzy telefon to 404, nie 403', async () => {
    // Distinguishing "doesn't exist" from "exists, but not for you" would reveal
    // the contents of someone else's rack.
    const res = await api('GET', `/devices/${s.devices.ofTeamB}`, {
      token: s.accounts.testerA.token,
    });
    expect(res.status).toBe(404);
  });

  it('własny telefon zespołu jest dostępny', async () => {
    const res = await api('GET', `/devices/${s.devices.ofTeamA}`, {
      token: s.accounts.testerA.token,
    });
    expect(res.status).toBe(200);
  });

  const routesWithSerial = [
    { method: 'POST', path: '/control', description: 'przejęcie' },
    { method: 'DELETE', path: '/control', description: 'zwolnienie' },
    { method: 'POST', path: '/keyevent', description: 'klawisz' },
    { method: 'POST', path: '/stream-ticket', description: 'bilet na podgląd' },
    { method: 'POST', path: '/shell', description: 'powłoka' },
    { method: 'GET', path: '/info', description: 'informacje' },
  ];

  it.each(routesWithSerial)(
    'cudzego telefonu nie da się dotknąć przez $description',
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

describe('Statystyki nie wyciekają poza zakres', () => {
  it('analityka pokazuje wyłącznie własne urządzenia', async () => {
    const res = await api('GET', '/analytics/top-devices', { token: s.accounts.testerA.token });
    if (res.status === 403) return; // role with no analytics access — also fine

    const serials = JSON.stringify(res.body);
    expect(serials).not.toContain(s.devices.ofTeamB);
  });

  it('ostrzeżenia nie zdradzają cudzych telefonów', async () => {
    const res = await api('GET', '/alerts', { token: s.accounts.testerA.token });
    expect(res.status).toBe(200);
    const content = JSON.stringify(res.body);
    expect(content).not.toContain(s.devices.ofTeamB);
    expect(content).not.toContain(s.devices.withoutPool);
  });
});

describe('Trasy poza listą urządzeń też trzymają zakres', () => {
  it('nie da się zarezerwować telefonu, którego się nie widzi', async () => {
    // Booking is a separate route, so it could bypass the visibility guard — and
    // booking someone else's phone is a future takeover of it.
    const start = new Date(Date.now() + 3600_000).toISOString();
    const end = new Date(Date.now() + 7200_000).toISOString();

    const res = await api('POST', '/bookings', {
      token: s.accounts.testerA.token,
      body: { serial: s.devices.ofTeamB, startsAt: start, endsAt: end },
    });

    expect([403, 404]).toContain(res.status);
  });

  it('artefakt cudzej sesji nie jest do pobrania', async () => {
    // A session log carries everything that happened on the phone — including
    // what a stranger typed.
    const foreign = await api('GET', '/artifacts', { token: s.admin });
    const stranger = foreign.body.artifacts?.[0];
    if (!stranger) return; // no artifacts on the farm — nothing to check

    const res = await api('GET', `/artifacts/${stranger.id}/download`, {
      token: s.accounts.testerA.token,
    });
    expect(res.status).toBe(404);
  });

  it('lista kont nie wychodzi poza to, co rola ma widzieć', async () => {
    const res = await api('GET', '/users', { token: s.accounts.leadA.token });
    if (res.status !== 200) return; // role with no access — fine

    // A lead sees people but has no right to learn their passwords or tokens.
    const content = JSON.stringify(res.body);
    expect(content).not.toMatch(/passwordHash|password_hash|tokenHash/i);
  });
});
