import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { api, farmUp } from '../harness.js';
import { setup, teardown, refreshPresence, type Environment } from '../fixtures.js';

/**
 * Moving people and phones.
 *
 * Adding and removing are the easy cases. Real life is a MOVE: someone goes from
 * team to team, a phone travels from pool to pool. Then one question matters,
 * asked from both sides at once — who gained the phone and who lost it. Checking
 * only one side lets through the worst bug: access left over from before.
 *
 * Separately we check moving a phone someone is holding right now — because it
 * happens by accident and must end in something predictable.
 */

let s: Environment;

beforeAll(async () => {
  if (!(await farmUp())) {
    throw new Error('Farm not responding — run ./ops/farm.sh start');
  }
  s = await setup();
}, 180_000);

afterAll(async () => {
  await teardown();
});

/**
 * Every scenario finds the same layout.
 *
 * Without this, the first failing test leaves a phone in someone else's pool and
 * the rest fall over for a reason unrelated to what they check — and you hunt
 * for the bug where it isn't.
 */
beforeEach(async () => {
  await api('POST', `/pools/${s.sharedPool}/devices`, {
    token: s.admin,
    body: { serial: s.devices.shared },
  });
  await api('PATCH', `/users/${s.accounts.testerA.id}`, {
    token: s.admin,
    body: { teamId: s.teamA },
  });
});

const sees = async (token: string, serial: string): Promise<boolean> => {
  const res = await api('GET', '/devices?limit=200', { token });
  return res.body.devices.some((d: any) => d.serial === serial);
};

/** Moves a phone to the given pool; `null` means quarantine. */
async function move(serial: string, poolId: string | null) {
  if (poolId === null) {
    // Removing from a pool requires naming the pool the phone is currently in.
    const stan = await api('GET', `/devices/${serial}`, { token: s.admin });
    const present = stan.body.device.poolId;
    if (present) {
      await api('DELETE', `/pools/${present}/devices/${serial}`, { token: s.admin });
    }
    return;
  }
  const res = await api('POST', `/pools/${poolId}/devices`, {
    token: s.admin,
    body: { serial },
  });
  expect(res.status, `przeniesienie ${serial} nie powiodło się`).toBe(200);
}

describe('Przeniesienie osoby między zespołami', () => {
  it('zmiana zespołu zabiera stary dostęp i daje nowy w jednym ruchu', async () => {
    const tester = s.accounts.testerA;

    expect(await sees(tester.token, s.devices.ofTeamA)).toBe(true);
    expect(await sees(tester.token, s.devices.ofTeamB)).toBe(false);

    await api('PATCH', `/users/${tester.id}`, { token: s.admin, body: { teamId: s.teamB } });

    // The worst possible bug is access left over from before — that's why we
    // check both sides, not just the new one.
    expect(
      await sees(tester.token, s.devices.ofTeamA),
      'po przejściu do zespołu B nadal widzi telefony zespołu A'
    ).toBe(false);
    expect(await sees(tester.token, s.devices.ofTeamB)).toBe(true);

    // The shared pool belongs to everyone and isn't affected by moves.
    expect(await sees(tester.token, s.devices.shared)).toBe(true);

    await api('PATCH', `/users/${tester.id}`, { token: s.admin, body: { teamId: s.teamA } });
  });

  it('token API idzie za kontem, nie za zespołem z chwili wydania', async () => {
    // A CI secret lives for months; scope must follow who someone IS today, not
    // who they were when the token was issued.
    const issued = await api('POST', '/user/tokens', {
      token: s.accounts.testerA.token,
      body: { title: 'e2e-token-przenosiny' },
    });
    const token = issued.body.token as string;

    expect(await sees(token, s.devices.ofTeamA)).toBe(true);

    await api('PATCH', `/users/${s.accounts.testerA.id}`, {
      token: s.admin,
      body: { teamId: s.teamB },
    });

    expect(
      await sees(token, s.devices.ofTeamA),
      'stary token nadal otwiera telefony poprzedniego zespołu'
    ).toBe(false);
    expect(await sees(token, s.devices.ofTeamB)).toBe(true);

    await api('PATCH', `/users/${s.accounts.testerA.id}`, {
      token: s.admin,
      body: { teamId: s.teamA },
    });
  });
});

describe('Przeniesienie telefonu między pulami', () => {
  /**
   * A cross product: four possible phone placements times five roles.
   *
   * Written out explicitly rather than derived from the same rule as the code —
   * otherwise the test would repeat the implementation's bug instead of catching it.
   */
  const placements = [
    {
      where: 'pula wspólna',
      pool: () => s.sharedPool,
      viewer: ['testerWithoutTeam', 'testerA', 'viewerA', 'leadA', 'testerB'],
    },
    {
      where: 'pula zespołu A',
      pool: () => s.poolA,
      viewer: ['testerA', 'viewerA', 'leadA'],
    },
    {
      where: 'pula zespołu B',
      pool: () => s.poolB,
      viewer: ['testerB'],
    },
    {
      where: 'kwarantanna (bez puli)',
      pool: () => null,
      viewer: [],
    },
  ] as const;

  it.each(placements)(
    'telefon w „$where" widzą dokładnie właściwe osoby',
    async ({ pool, viewer }) => {
      const serial = s.devices.shared;
      await move(serial, pool());

      for (const [name, account] of Object.entries(s.accounts)) {
        const should = (viewer as readonly string[]).includes(name);
        expect(
          await sees(account.token, serial),
          should
            ? `${name} POWINIEN widzieć telefon, a nie widzi`
            : `${name} widzi telefon, którego widzieć NIE POWINIEN`
        ).toBe(should);
      }

      // The admin sees the phone in each of these places — otherwise they'd
      // have no way to move it further.
      expect(await sees(s.admin, serial)).toBe(true);
    }
  );

  it('po całej wędrówce telefon wraca do puli wspólnej', async () => {
    await move(s.devices.shared, s.sharedPool);
    expect(await sees(s.accounts.testerWithoutTeam.token, s.devices.shared)).toBe(true);
  });

  it('przeniesienie nie zostawia telefonu w dwóch pulach naraz', async () => {
    await move(s.devices.shared, s.poolA);

    // The assignment lives in the device column, so "two pools at once" is
    // impossible by definition — we check that the device list says the same.
    const stan = await api('GET', `/devices/${s.devices.shared}`, { token: s.admin });
    expect(stan.body.device.poolId).toBe(s.poolA);

    const list = (await api('GET', '/devices?limit=200', { token: s.admin })).body.devices;
    const row = list.find((d: any) => d.serial === s.devices.shared);
    expect(row.poolId).toBe(s.poolA);
    expect(row.unassigned).toBeFalsy();

    await move(s.devices.shared, s.sharedPool);
  });
});

describe('Przeniesienie telefonu, który ktoś właśnie trzyma', () => {
  it('sesja nie zostaje po cichu w rękach osoby, która straciła dostęp', async () => {
    // This happens by accident: the admin tidies up pools without knowing
    // someone is working. The result must be predictable — either the phone
    // stays with the worker, or the session ends. What is NOT allowed: leaving
    // the device "busy" under someone who can no longer either use or release it.
    await refreshPresence(s.devices.shared);
    const working = s.accounts.testerWithoutTeam.token;

    const takeover = await api('POST', `/devices/${s.devices.shared}/control`, {
      token: working,
      body: {},
    });
    expect(takeover.status).toBe(201);

    // The admin moves the phone to a team pool the worker doesn't belong to.
    await move(s.devices.shared, s.poolB);

    const canSee = await sees(working, s.devices.shared);
    const release = await api('DELETE', `/devices/${s.devices.shared}/control`, {
      token: working,
    });

    // Whatever happens to visibility, the device must not be locked forever:
    // either the worker releases it, or the admin does.
    const afterRelease = await api('GET', `/devices/${s.devices.shared}`, { token: s.admin });
    const blocked =
      afterRelease.body.activeSession !== null && !canSee && release.status !== 200;

    if (blocked) {
      // An emergency escape hatch for the admin must exist.
      const byAdmin = await api('DELETE', `/devices/${s.devices.shared}/control`, {
        token: s.admin,
      });
      expect(
        byAdmin.status,
        'ani pracujący, ani administrator nie mogą zwolnić przeniesionego telefonu'
      ).toBe(200);
    }

    await move(s.devices.shared, s.sharedPool);
    const end = await api('GET', `/devices/${s.devices.shared}`, { token: s.admin });
    expect(end.body.activeSession).toBeNull();
  });
});
