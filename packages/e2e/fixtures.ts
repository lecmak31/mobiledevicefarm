import { api, adminToken, TEST_PASSWORD } from './harness.js';

/**
 * Scenario data.
 *
 * We create our own teams, pools, accounts and devices with an `e2e-` prefix so
 * tests never touch the real farm layout — cable-connected phones stay put. Test
 * devices are dummy rows in the DB: checking visibility and permissions needs no
 * real hardware, and real hardware dislikes having its session pulled mid-work.
 */

const PREFIX = 'e2e-';

export interface Account {
  email: string;
  password: string;
  role: string;
  token: string;
  id: string;
  team: string | null;
}

export interface Environment {
  admin: string;
  teamA: string;
  teamB: string;
  sharedPool: string;
  poolA: string;
  poolB: string;
  /** serial → description, for readable messages in tests */
  devices: {
    shared: string;
    ofTeamA: string;
    ofTeamB: string;
    withoutPool: string;
  };
  accounts: Record<'testerWithoutTeam' | 'testerA' | 'viewerA' | 'leadA' | 'testerB', Account>;
}

let db: any;
let schema: any;

async function base() {
  if (!db) {
    ({ db } = await import('@mdf/server/src/db/client.js'));
    schema = await import('@mdf/server/src/db/schema.js');
  }
  return { db, schema };
}

async function createAccount(
  adminToken: string,
  name: string,
  role: string,
  teamId: string | null
): Promise<Account> {
  const email = `${PREFIX}${name}@example.com`;

  // Accounts are created by the admin via /auth/register — self-registration
  // is disabled, so this is the only path and the one we want to test.
  const res = await api('POST', '/auth/register', {
    token: adminToken,
    body: { email, name: `E2E ${name}`, password: TEST_PASSWORD, role: role, teamId },
  });
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(`Failed to create account ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  }

  const id = res.body.user?.id ?? res.body.id;

  // Admin-created accounts are forced to change their password on first login —
  // the scenarios are about permissions, not that path, so we clear the flag
  // directly in the DB.
  const { db: d, schema: s } = await base();
  const { eq } = await import('drizzle-orm');
  await d.update(s.users).set({ mustChangePassword: false }).where(eq(s.users.id, id));

  const { login } = await import('./harness.js');
  const token = await login(email, TEST_PASSWORD);

  return { email, password: TEST_PASSWORD, role, token, id, team: teamId };
}

async function createDevice(serial: string, poolId: string | null) {
  const { db: d, schema: s } = await base();
  await d
    .insert(s.devices)
    .values({
      serial,
      platform: 'android',
      model: 'E2E Phone',
      manufacturer: 'e2e',
      status: 'online',
      streamUrl: 'ws://127.0.0.1:1',
      poolId,
      lastHeartbeat: new Date(),
      batteryLevel: 90,
      batteryPowered: true,
      batteryTemperature: 30,
    })
    .onConflictDoUpdate({
      target: s.devices.serial,
      set: { poolId, status: 'online', lastHeartbeat: new Date() },
    });
}

/**
 * Refreshes a dummy device's presence.
 *
 * The server marks offline anything silent for more than 15 s, and dummies have
 * no provider to beat for them. So before a scenario that needs an "online"
 * device we bump the timestamp.
 */
export async function refreshPresence(serial: string) {
  const { db: d, schema: s } = await base();
  const { eq } = await import('drizzle-orm');
  await d
    .update(s.devices)
    .set({ status: 'online', lastHeartbeat: new Date() })
    .where(eq(s.devices.serial, serial));
}

export async function setup(): Promise<Environment> {
  const admin = await adminToken();
  await cleanup();

  const teamA = (await api('POST', '/teams', { token: admin, body: { name: `${PREFIX}zespol-A` } })).body.team.id;
  const teamB = (await api('POST', '/teams', { token: admin, body: { name: `${PREFIX}zespol-B` } })).body.team.id;

  const pool = async (name: string, teamId: string | null) =>
    (await api('POST', '/pools', { token: admin, body: { name: `${PREFIX}${name}`, teamId } })).body.pool.id;

  const sharedPool = await pool('wspolna', null);
  const poolA = await pool('pula-A', teamA);
  const poolB = await pool('pula-B', teamB);

  const devices = {
    shared: 'E2E-WSPOLNE',
    ofTeamA: 'E2E-ZESPOL-A',
    ofTeamB: 'E2E-ZESPOL-B',
    withoutPool: 'E2E-BEZ-PULI',
  };
  await createDevice(devices.shared, sharedPool);
  await createDevice(devices.ofTeamA, poolA);
  await createDevice(devices.ofTeamB, poolB);
  await createDevice(devices.withoutPool, null);

  const accounts = {
    testerWithoutTeam: await createAccount(admin, 'tester-bez-zespolu', 'tester', null),
    testerA: await createAccount(admin, 'tester-a', 'tester', teamA),
    viewerA: await createAccount(admin, 'viewer-a', 'viewer', teamA),
    leadA: await createAccount(admin, 'lider-a', 'team-lead', teamA),
    testerB: await createAccount(admin, 'tester-b', 'tester', teamB),
  };

  return { admin, teamA, teamB, sharedPool, poolA, poolB, devices, accounts };
}

/**
 * Cleans up after itself.
 *
 * Order follows the foreign keys: first what references devices and accounts,
 * then those rows themselves. Also called BEFORE setup — an interrupted run
 * must not block the next one.
 */
export async function cleanup() {
  const { db: d, schema: s } = await base();
  const { like, inArray, eq, or, isNull } = await import('drizzle-orm');

  const devices = await d
    .select({ id: s.devices.id })
    .from(s.devices)
    .where(like(s.devices.serial, 'E2E-%'));
  const deviceIds = devices.map((u: any) => u.id);

  if (deviceIds.length > 0) {
    await d.delete(s.deviceAlerts).where(inArray(s.deviceAlerts.deviceId, deviceIds));
    await d.delete(s.sessionArtifacts).where(inArray(s.sessionArtifacts.deviceId, deviceIds));
    await d.delete(s.deviceBookings).where(inArray(s.deviceBookings.deviceId, deviceIds));
    await d.delete(s.deviceSessions).where(inArray(s.deviceSessions.deviceId, deviceIds));
    await d.delete(s.devices).where(inArray(s.devices.id, deviceIds));
  }

  const accounts = await d
    .select({ id: s.users.id })
    .from(s.users)
    .where(like(s.users.email, `${PREFIX}%`));
  const accountIds = accounts.map((u: any) => u.id);

  if (accountIds.length > 0) {
    await d.delete(s.deviceSessions).where(inArray(s.deviceSessions.userId, accountIds));
    await d.delete(s.accessTokens).where(inArray(s.accessTokens.userId, accountIds));
    await d.delete(s.adbKeys).where(inArray(s.adbKeys.userId, accountIds));
    await d.delete(s.auditLogs).where(inArray(s.auditLogs.userId, accountIds));
    await d.delete(s.deviceBookings).where(inArray(s.deviceBookings.userId, accountIds));
    await d.delete(s.bookingSeries).where(inArray(s.bookingSeries.userId, accountIds));
    await d.delete(s.users).where(inArray(s.users.id, accountIds));
  }

  await d.delete(s.devicePools).where(like(s.devicePools.name, `${PREFIX}%`));
  await d.delete(s.teams).where(like(s.teams.name, `${PREFIX}%`));
}
