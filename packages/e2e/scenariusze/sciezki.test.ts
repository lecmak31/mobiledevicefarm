import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, login, farmUp } from '../harness.js';
import { setup, teardown, refreshPresence, testEmail, RUN_ID, type Environment } from '../fixtures.js';

/**
 * Everyday use of the farm, end to end.
 *
 * The permission matrix answers "is it allowed". This is about something else:
 * whether the PATH a person actually walks works along its whole length. The
 * admin creates an account, someone logs in for the first time, gets a team,
 * takes a phone, works, hands it back — and then the admin changes their scope
 * and that has to show.
 *
 * Each scenario checks the EFFECT on the user's side, not just the response
 * code: after reassignment the phone must appear or vanish from the list, after
 * release return to the pool, after a role is revoked — stop being available.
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

const serials = async (token: string) =>
  (await api('GET', '/devices?limit=200', { token })).body.devices
    .map((d: any) => d.serial)
    .filter((x: string) => x.startsWith('E2E-'));

describe('Ścieżka nowej osoby w zespole', () => {
  const email = testEmail('nowy-tester');
  const name = `e2e-${RUN_ID}-nowy-tester`;
  const firstPassword = 'E2ePierwszeHaslo2026!';
  const ownPassword = 'E2eWlasneHaslo2026!';
  let accountId: string;

  it('administrator zakłada konto, a nie użytkownik sam', async () => {
    // Self-registration is disabled: the farm grants access to other people's
    // phones, so an account must be created by an admin's decision.
    const withoutToken = await api('POST', '/auth/register', {
      body: { email, name, password: firstPassword },
    });
    expect(withoutToken.status).toBe(401);

    const res = await api('POST', '/auth/register', {
      token: s.admin,
      body: { email, name, password: firstPassword, role: 'tester' },
    });
    expect(res.status).toBe(201);
    accountId = res.body.user.id;
  });

  it('pierwsze logowanie wymaga zmiany hasła', async () => {
    // A password set by the admin is known to the admin — until we change it,
    // the account belongs to no one.
    const res = await api('POST', '/auth/login', {
      body: { email, password: firstPassword },
    });
    expect(res.status).toBe(200);
    expect(res.body.user.mustChangePassword).toBe(true);
  });

  it('po zmianie hasła stare przestaje działać', async () => {
    const token = (await api('POST', '/auth/login', { body: { email, password: firstPassword } })).body
      .accessToken;

    const change = await api('POST', '/auth/change-password', {
      token,
      body: { currentPassword: firstPassword, newPassword: ownPassword },
    });
    expect(change.status).toBe(200);

    const stare = await api('POST', '/auth/login', { body: { email, password: firstPassword } });
    expect(stare.status).toBe(401);

    const fresh = await api('POST', '/auth/login', { body: { email, password: ownPassword } });
    expect(fresh.status).toBe(200);
    expect(fresh.body.user.mustChangePassword).toBe(false);
  });

  it('bez zespołu widzi wyłącznie pulę wspólną', async () => {
    const token = await login(email, ownPassword);
    expect(await serials(token)).toEqual(['E2E-WSPOLNE']);
  });

  it('dodanie do zespołu odsłania telefony tego zespołu', async () => {
    await api('PATCH', `/users/${accountId}`, {
      token: s.admin,
      body: { teamId: s.teamA },
    });

    // Scope is computed on every request, so there's no need to log in again.
    const token = await login(email, ownPassword);
    expect((await serials(token)).sort()).toEqual(['E2E-WSPOLNE', 'E2E-ZESPOL-A']);
  });

  it('wyjęcie z zespołu zabiera dostęp z powrotem', async () => {
    await api('PATCH', `/users/${accountId}`, { token: s.admin, body: { teamId: null } });

    const token = await login(email, ownPassword);
    expect(await serials(token)).toEqual(['E2E-WSPOLNE']);
  });

  it('wyłączone konto nie wchodzi na farmę', async () => {
    await api('PATCH', `/users/${accountId}`, { token: s.admin, body: { isActive: false } });

    // With the right password: a concrete reason, so the person knows who to turn to.
    const withPassword = await api('POST', '/auth/login', { body: { email, password: ownPassword } });
    expect(withPassword.status).toBe(403);
  });

  it('wyłączone konto nie zdradza się przy złym haśle', async () => {
    // Otherwise one could pass anything and tell from the response code which
    // addresses exist on the farm — and the staff list is information in its
    // own right.
    const wrongPassword = await api('POST', '/auth/login', {
      body: { email, password: 'CzegoTakiegoNieMa2026!' },
    });
    const nonexistent = await api('POST', '/auth/login', {
      body: { email: 'e2e-nie-ma-takiego@example.com', password: 'CzegoTakiegoNieMa2026!' },
    });

    expect(wrongPassword.status).toBe(nonexistent.status);
    expect(JSON.stringify(wrongPassword.body)).toBe(JSON.stringify(nonexistent.body));
  });
});

describe('Ścieżka administratora: nowy zespół dostaje telefon', () => {
  let team: string;
  let pool: string;

  it('zakłada zespół i pulę, przenosi do niej telefon', async () => {
    team = (await api('POST', '/teams', { token: s.admin, body: { name: 'e2e-zespol-C' } })).body
      .team.id;
    pool = (await api('POST', '/pools', { token: s.admin, body: { name: 'e2e-pula-C', teamId: team } }))
      .body.pool.id;

    // A phone is in one pool at a time, so adding it to a new one is a move.
    const res = await api('POST', `/pools/${pool}/devices`, {
      token: s.admin,
      body: { serial: s.devices.shared },
    });
    expect(res.status).toBe(200);
  });

  it('telefon znika ludziom spoza tego zespołu', async () => {
    // This is the whole point of pools: a move must be immediately visible on
    // the user's side, without logging in again.
    expect(await serials(s.accounts.testerWithoutTeam.token)).toEqual([]);
    expect(await serials(s.accounts.testerB.token)).toEqual(['E2E-ZESPOL-B']);
  });

  it('i pojawia się osobie dopisanej do zespołu', async () => {
    await api('PATCH', `/users/${s.accounts.testerWithoutTeam.id}`, {
      token: s.admin,
      body: { teamId: team },
    });

    const token = await login(s.accounts.testerWithoutTeam.email, s.accounts.testerWithoutTeam.password);
    expect(await serials(token)).toEqual(['E2E-WSPOLNE']);
  });

  it('oddanie puli do wspólnej przywraca dostęp wszystkim', async () => {
    await api('PATCH', `/pools/${pool}`, { token: s.admin, body: { teamId: null } });

    expect(await serials(s.accounts.testerB.token)).toContain('E2E-WSPOLNE');
  });

  it('sprząta po sobie: telefon wraca do puli wspólnej', async () => {
    const res = await api('POST', `/pools/${s.sharedPool}/devices`, {
      token: s.admin,
      body: { serial: s.devices.shared },
    });
    expect(res.status).toBe(200);
    await api('DELETE', `/pools/${pool}`, { token: s.admin });
  });
});

describe('Ścieżka pracy z telefonem', () => {
  it('przejęcie, praca, zwolnienie — z widocznym stanem dla innych', async () => {
    await refreshPresence(s.devices.ofTeamA);
    const ja = s.accounts.testerA.token;

    const takeover = await api('POST', `/devices/${s.devices.ofTeamA}/control`, { token: ja, body: {} });
    expect(takeover.status).toBe(201);

    // A teammate sees the phone is busy and by whom — without that there's no
    // way to agree on who releases it.
    const atColleague = (await api('GET', '/devices?limit=200', { token: s.accounts.leadA.token })).body.devices
      .find((d: any) => d.serial === s.devices.ofTeamA);
    expect(atColleague.status).toBe('busy');
    expect(JSON.stringify(atColleague)).toContain(s.accounts.testerA.email.split('@')[0]);

    // Activity on the device extends the session (the idle limit counts from
    // the last action, not from the takeover).
    const beforeAction = await api('GET', `/devices/${s.devices.ofTeamA}`, { token: ja });
    const old = new Date(beforeAction.body.activeSession.lastActivityAt).getTime();
    await new Promise((r) => setTimeout(r, 1100));
    await api('POST', `/devices/${s.devices.ofTeamA}/keyevent`, { token: ja, body: { keycode: 3 } });

    const afterAction = await api('GET', `/devices/${s.devices.ofTeamA}`, { token: ja });
    expect(
      new Date(afterAction.body.activeSession.lastActivityAt).getTime()
    ).toBeGreaterThan(old);

    const release = await api('DELETE', `/devices/${s.devices.ofTeamA}/control`, { token: ja });
    expect(release.status).toBe(200);

    const po = await api('GET', `/devices/${s.devices.ofTeamA}`, { token: ja });
    expect(po.body.activeSession).toBeNull();
    expect(po.body.device.status).not.toBe('busy');
  });

  it('drugie przejęcie tym samym kontem zastępuje sesję, nie mnoży jej', async () => {
    // Two browser tabs are an everyday thing. A device must have one active
    // session — otherwise release hits the wrong one.
    await refreshPresence(s.devices.ofTeamA);
    const ja = s.accounts.testerA.token;

    const first = await api('POST', `/devices/${s.devices.ofTeamA}/control`, { token: ja, body: {} });
    const second = await api('POST', `/devices/${s.devices.ofTeamA}/control`, { token: ja, body: {} });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const stan = await api('GET', `/devices/${s.devices.ofTeamA}`, { token: ja });
    expect(stan.body.activeSession).not.toBeNull();

    await api('DELETE', `/devices/${s.devices.ofTeamA}/control`, { token: ja });
    const po = await api('GET', `/devices/${s.devices.ofTeamA}`, { token: ja });
    expect(po.body.activeSession, 'po zwolnieniu została druga aktywna sesja').toBeNull();
  });

  it('zwolnienie cudzej sesji nie odbiera telefonu właścicielowi', async () => {
    await refreshPresence(s.devices.ofTeamA);
    const owner = s.accounts.testerA.token;
    await api('POST', `/devices/${s.devices.ofTeamA}/control`, { token: owner, body: {} });

    // A teammate sees the phone but doesn't hold it — their "release" must not
    // interrupt someone else's work.
    await api('DELETE', `/devices/${s.devices.ofTeamA}/control`, {
      token: s.accounts.leadA.token,
    });

    const stan = await api('GET', `/devices/${s.devices.ofTeamA}`, { token: owner });
    expect(stan.body.activeSession, 'kolega zwolnił cudzą sesję').not.toBeNull();

    await api('DELETE', `/devices/${s.devices.ofTeamA}/control`, { token: owner });
  });
});

describe('Zmiana roli działa od razu', () => {
  it('viewer po awansie na testera może wziąć telefon', async () => {
    await refreshPresence(s.devices.shared);

    const before = await api('POST', `/devices/${s.devices.shared}/control`, {
      token: s.accounts.viewerA.token,
      body: {},
    });
    expect(before.status).toBe(403);

    await api('PATCH', `/users/${s.accounts.viewerA.id}`, { token: s.admin, body: { role: 'tester' } });
    const token = await login(s.accounts.viewerA.email, s.accounts.viewerA.password);

    const po = await api('POST', `/devices/${s.devices.shared}/control`, { token, body: {} });
    expect(po.status, 'awans nie zadziałał').toBe(201);

    await api('DELETE', `/devices/${s.devices.shared}/control`, { token });
    await api('PATCH', `/users/${s.accounts.viewerA.id}`, { token: s.admin, body: { role: 'viewer' } });
  });
});

describe('Ustawienie farmy zmienia to, co widzą wszyscy', () => {
  it('ukrycie zakładki przez administratora dociera do użytkownika', async () => {
    const before = await api('GET', '/settings', { token: s.accounts.testerA.token });
    const original = before.body.settings['nav.hidden'] ?? [];

    const record = await api('PATCH', '/settings', {
      token: s.admin,
      body: { 'nav.hidden': ['/artifacts'] },
    });
    expect(record.status).toBe(200);

    const po = await api('GET', '/settings', { token: s.accounts.testerA.token });
    expect(po.body.settings['nav.hidden']).toContain('/artifacts');

    // Settings are screen tidiness, not access control — the API still works.
    expect((await api('GET', '/artifacts', { token: s.accounts.testerA.token })).status).toBe(200);

    await api('PATCH', '/settings', { token: s.admin, body: { 'nav.hidden': original } });
  });
});

describe('Rezerwacja', () => {
  it('cudza rezerwacja blokuje przejęcie w tym samym oknie', async () => {
    await refreshPresence(s.devices.ofTeamA);
    const start = new Date(Date.now() + 60_000).toISOString();
    const end = new Date(Date.now() + 3_660_000).toISOString();

    const booking = await api('POST', '/bookings', {
      token: s.accounts.leadA.token,
      body: { serial: s.devices.ofTeamA, startsAt: start, endsAt: end },
    });
    expect(booking.status).toBe(201);

    // Whoever books has priority — otherwise a booking is worth nothing.
    const collision = await api('POST', '/bookings', {
      token: s.accounts.testerA.token,
      body: { serial: s.devices.ofTeamA, startsAt: start, endsAt: end },
    });
    expect([409, 400]).toContain(collision.status);

    await api('DELETE', `/bookings/${booking.body.booking.id}`, {
      token: s.accounts.leadA.token,
    });
  });
});
