import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, farmUp, API, testPassword } from '../harness.js';
import { setup, teardown, refreshPresence, testEmail, RUN_ID, type Environment } from '../fixtures.js';

/**
 * What each role is allowed to do.
 *
 * The matrix checked on a live farm, route by route. We care about two error
 * directions at once: "too much" (a role reaches where it shouldn't) and "too
 * little" (a role can't do something it was created for). The first is a hole,
 * the second — broken work.
 */

let s: Environment;
/** The matrix writes a real farm setting — put the owner's value back afterwards. */
let alertsEnabledBefore: unknown;

beforeAll(async () => {
  if (!(await farmUp())) {
    throw new Error('Farm not responding — run ./ops/farm.sh start');
  }
  s = await setup();
  alertsEnabledBefore = (await api('GET', '/settings', { token: s.admin })).body?.settings?.['alerts.enabled'];
}, 120_000);

afterAll(async () => {
  if (typeof alertsEnabledBefore === 'boolean') {
    await api('PATCH', '/settings', { token: s.admin, body: { 'alerts.enabled': alertsEnabledBefore } });
  }
  await teardown();
});

/** Whether the response means "not allowed", regardless of the details. */
const denial = (status: number) => status === 401 || status === 403;

interface Attempt {
  name: string;
  method: string;
  path: () => string;
  body?: unknown;
  /** Roles that MUST have access. The rest must be denied. */
  allowed: Array<keyof Environment['accounts'] | 'admin'>;
}

const ATTEMPTS: Attempt[] = [
  {
    name: 'lista urządzeń',
    method: 'GET',
    path: () => '/devices',
    allowed: ['admin', 'testerWithoutTeam', 'testerA', 'viewerA', 'leadA', 'testerB'],
  },
  {
    name: 'przejęcie urządzenia',
    method: 'POST',
    path: () => `/devices/${s.devices.shared}/control`,
    allowed: ['admin', 'testerWithoutTeam', 'testerA', 'leadA', 'testerB'],
  },
  {
    name: 'dziennik użycia',
    method: 'GET',
    path: () => '/audit',
    allowed: ['admin'],
  },
  {
    // Numbers about HARDWARE: how many phones are free, how loaded the farm is.
    // Visible to everyone who works on the farm — and already narrowed to the
    // devices that person can see.
    name: 'analityka sprzętu',
    method: 'GET',
    path: () => '/analytics/live',
    allowed: ['admin', 'testerWithoutTeam', 'testerA', 'viewerA', 'leadA', 'testerB'],
  },
  {
    // Numbers about PEOPLE: who worked how much. This is colleagues' personal
    // data, so a separate permission.
    name: 'ranking osób',
    method: 'GET',
    path: () => '/analytics/top-users',
    allowed: ['admin', 'leadA'],
  },
  {
    name: 'lista kont',
    method: 'GET',
    path: () => '/users',
    allowed: ['admin', 'leadA'],
  },
  {
    name: 'zakładanie konta',
    method: 'POST',
    path: () => '/auth/register',
    body: { email: testEmail('nowy'), name: `e2e-${RUN_ID}-nowy`, password: testPassword() },
    allowed: ['admin'],
  },
  {
    name: 'zakładanie puli',
    method: 'POST',
    path: () => '/pools',
    body: { name: 'e2e-proba-uprawnien' },
    allowed: ['admin'],
  },
  {
    name: 'ustawienia farmy (odczyt)',
    method: 'GET',
    path: () => '/settings',
    allowed: ['admin', 'testerWithoutTeam', 'testerA', 'viewerA', 'leadA', 'testerB'],
  },
  {
    name: 'ustawienia farmy (zapis)',
    method: 'PATCH',
    path: () => '/settings',
    body: { 'alerts.enabled': true },
    allowed: ['admin'],
  },
  {
    name: 'artefakty sesji',
    method: 'GET',
    path: () => '/artifacts',
    allowed: ['admin', 'testerWithoutTeam', 'testerA', 'viewerA', 'leadA', 'testerB'],
  },
  {
    name: 'ostrzeżenia farmy',
    method: 'GET',
    path: () => '/alerts',
    allowed: ['admin', 'testerWithoutTeam', 'testerA', 'viewerA', 'leadA', 'testerB'],
  },
];

describe('Macierz uprawnień', () => {
  const role = ['admin', 'testerWithoutTeam', 'testerA', 'viewerA', 'leadA', 'testerB'] as const;

  const cases = ATTEMPTS.flatMap((attempt) =>
    role.map((role) => ({
      attempt: attempt.name,
      role,
      canAccess: attempt.allowed.includes(role as never),
      def: attempt,
    }))
  );

  it.each(cases)('$role / $attempt → canAccess: $canAccess', async ({ role, canAccess, def }) => {
    const token = role === 'admin' ? s.admin : s.accounts[role as keyof typeof s.accounts].token;
    await refreshPresence(s.devices.shared);

    const res = await api(def.method, def.path(), { token, body: def.body });

    if (canAccess) {
      expect(
        denial(res.status),
        `${role} nie może ${def.name} (${res.status} ${JSON.stringify(res.body).slice(0, 120)})`
      ).toBe(false);
    } else {
      expect(
        denial(res.status),
        `${role} SIĘGNĄŁ tam, gdzie nie powinien: ${def.name} → ${res.status}`
      ).toBe(true);
    }

    // Clean up after a takeover so the next role finds the device free.
    if (def.name === 'przejęcie urządzenia' && !denial(res.status)) {
      await api('DELETE', `/devices/${s.devices.shared}/control`, { token });
    }
  });
});

describe('Brak uwierzytelnienia', () => {
  const trasy = ['/devices', '/audit', '/alerts', '/artifacts', '/users', '/settings'];

  it.each(trasy)('%s bez tokenu odmawia', async (path) => {
    const res = await api('GET', path);
    expect(denial(res.status)).toBe(true);
  });
});

describe('Token API działa jak konto właściciela', () => {
  it('token testera pozwala na to samo co jego konto, ale nie na więcej', async () => {
    // Tokens are the only entry point for automation; they inherit the owner's
    // permissions and cannot extend them.
    const created = await api('POST', '/user/tokens', {
      token: s.accounts.testerA.token,
      body: { title: 'e2e-token' },
    });
    expect(created.status).toBe(201);
    const token = created.body.token as string;

    const list = await api('GET', '/devices', { token });
    expect(list.status).toBe(200);
    const serials = list.body.devices.map((d: any) => d.serial);
    expect(serials).toContain(s.devices.ofTeamA);
    expect(serials).not.toContain(s.devices.ofTeamB);

    // The audit log is for the admin — a tester's token can't open it.
    expect(denial((await api('GET', '/audit', { token })).status)).toBe(true);

    // A token can't manage tokens: a stolen secret must not mint itself another
    // one, independent of the original account.
    expect(denial((await api('POST', '/user/tokens', { token, body: { title: 'x' } })).status)).toBe(true);
  });
});

describe('Zachowanie API wobec klientów CI', () => {
  it('POST bez danych, ale z nagłówkiem JSON, nie kończy się 400', async () => {
    // `curl -X POST -H 'Content-Type: application/json'` with no body is the
    // most ordinary pipeline call. It used to return 400 "Body cannot be empty"
    // — and that BEFORE permissions were checked, so the message spoke of
    // something entirely different from the real reason for the denial.
    const res = await fetch(
      `${API}/devices/${s.devices.shared}/control`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${s.accounts.viewerA.token}`,
        },
      }
    );
    // viewer can't take over anyway — but should be told so directly.
    expect(res.status).toBe(403);
  });
});
