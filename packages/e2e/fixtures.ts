import { randomBytes } from 'node:crypto';
import { api, login, testPassword } from './harness.js';

/**
 * Scenario data.
 *
 * We create our own teams, pools, accounts and devices with an `e2e-` prefix so
 * tests never touch the real farm layout — cable-connected phones stay put. Test
 * devices are dummy rows in the DB: checking visibility and permissions needs no
 * real hardware, and real hardware dislikes having its session pulled mid-work.
 */

const PREFIX = 'e2e-';
/** packages/gui-tests owns `e2e-gui-` / `E2E-GUI-` — never touch its data. */
const GUI_PREFIX = 'e2e-gui-';
const DEVICE_PREFIX = 'E2E-';
const GUI_DEVICE_PREFIX = 'E2E-GUI-';
/** Real phones on this farm — guarded so a typo can never put them in a test. */
const PROTECTED_SERIALS = new Set(['RZCW82JZ5EK', '00008150-001131CA1AE1401C']);

/**
 * Per test file: accounts that touched the audit log can't be deleted (FK), only
 * deactivated, so emails and names must not repeat between runs.
 */
export const RUN_ID = randomBytes(3).toString('hex');

/** A run-unique `e2e-` address for accounts a scenario creates itself. */
export const testEmail = (name: string) => `${PREFIX}${RUN_ID}-${name}@example.com`;

export interface Account {
  email: string;
  password: string;
  role: string;
  token: string;
  id: string;
  team: string | null;
}

export interface Environment {
  /** Access token of the harness's own `e2e-…-admin` account. */
  admin: string;
  adminAccount: Omit<Account, 'token' | 'team'>;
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

let closeDatabase: (() => Promise<void>) | undefined;

async function base() {
  if (!db) {
    ({ db, closeDatabase } = await import('@mdf/server/src/db/client.js'));
    schema = await import('@mdf/server/src/db/schema.js');
  }
  return { db, schema };
}

/**
 * The harness's own administrator.
 *
 * Created in-process with the server's `registerUser` (same as packages/gui-tests),
 * so the suite needs no credentials from `.env`. Logged in over real HTTP.
 */
async function createAdmin(): Promise<Environment['adminAccount'] & { token: string }> {
  const { registerUser } = await import('@mdf/server/src/services/auth.service.js');
  const email = testEmail('admin');
  const password = testPassword();
  const user = await registerUser(email, `${PREFIX}${RUN_ID}-admin`, password, 'admin', false);
  const token = await login(email, password);
  return { id: user.id, email, password, role: 'admin', token };
}

async function createAccount(
  adminToken: string,
  name: string,
  role: string,
  teamId: string | null
): Promise<Account> {
  const email = testEmail(name);
  const password = testPassword();

  // Accounts are created by the admin via /auth/register — self-registration
  // is disabled, so this is the only path and the one we want to test.
  const res = await api('POST', '/auth/register', {
    token: adminToken,
    body: { email, name: `${PREFIX}${RUN_ID}-${name}`, password, role: role, teamId },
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

  const token = await login(email, password);

  return { email, password, role, token, id, team: teamId };
}

async function createDevice(serial: string, poolId: string | null) {
  if (PROTECTED_SERIALS.has(serial) || !serial.startsWith(DEVICE_PREFIX) || serial.startsWith(GUI_DEVICE_PREFIX)) {
    throw new Error(`refusing to write non-test device ${serial}`);
  }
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
  await cleanup();
  const adminAccount = await createAdmin();
  const admin = adminAccount.token;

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

  return { admin, adminAccount: { id: adminAccount.id, email: adminAccount.email, password: adminAccount.password, role: 'admin' }, teamA, teamB, sharedPool, poolA, poolB, devices, accounts };
}

/**
 * Cleans up after itself.
 *
 * Order follows the foreign keys: first what references devices and accounts,
 * then those rows themselves. Also called BEFORE setup — an interrupted run
 * must not block the next one. Accounts referenced by the audit log or by
 * app_settings.updated_by can't be deleted; they are deactivated (no password,
 * `deletedAt` hides them from the admin list), as packages/gui-tests does.
 */
export async function cleanup() {
  const { db: d, schema: s } = await base();
  const { like, notLike, and, inArray, eq, or } = await import('drizzle-orm');

  const devices = await d
    .select({ id: s.devices.id })
    .from(s.devices)
    .where(and(like(s.devices.serial, `${DEVICE_PREFIX}%`), notLike(s.devices.serial, `${GUI_DEVICE_PREFIX}%`)));
  const deviceIds: string[] = devices.map((u: any) => u.id);

  const accounts = await d
    .select({ id: s.users.id })
    .from(s.users)
    .where(and(like(s.users.email, `${PREFIX}%`), notLike(s.users.email, `${GUI_PREFIX}%`)));
  const accountIds: string[] = accounts.map((u: any) => u.id);

  const sessionsWhere = [
    deviceIds.length ? inArray(s.deviceSessions.deviceId, deviceIds) : undefined,
    accountIds.length ? inArray(s.deviceSessions.userId, accountIds) : undefined,
  ].filter(Boolean);
  if (sessionsWhere.length) {
    const sessions = await d
      .select({ id: s.deviceSessions.id })
      .from(s.deviceSessions)
      .where(or(...sessionsWhere));
    const sessionIds: string[] = sessions.map((x: any) => x.id);
    if (sessionIds.length) {
      await d.delete(s.sessionFeedback).where(inArray(s.sessionFeedback.sessionId, sessionIds));
      await d.delete(s.sessionArtifacts).where(inArray(s.sessionArtifacts.sessionId, sessionIds));
      await d.delete(s.deviceSessions).where(inArray(s.deviceSessions.id, sessionIds));
    }
  }

  if (deviceIds.length > 0) {
    await d.delete(s.deviceAlerts).where(inArray(s.deviceAlerts.deviceId, deviceIds));
    await d.delete(s.sessionArtifacts).where(inArray(s.sessionArtifacts.deviceId, deviceIds));
    await d.delete(s.deviceBookings).where(inArray(s.deviceBookings.deviceId, deviceIds));
    await d.delete(s.bookingSeries).where(inArray(s.bookingSeries.deviceId, deviceIds));
    await d.delete(s.deviceQueue).where(inArray(s.deviceQueue.deviceId, deviceIds));
    await d.delete(s.devices).where(inArray(s.devices.id, deviceIds));
  }

  if (accountIds.length > 0) {
    await d.delete(s.sessionFeedback).where(inArray(s.sessionFeedback.userId, accountIds));
    await d.update(s.sessionFeedback).set({ reviewedBy: null }).where(inArray(s.sessionFeedback.reviewedBy, accountIds));
    await d.delete(s.accessTokens).where(inArray(s.accessTokens.userId, accountIds));
    await d.delete(s.adbKeys).where(inArray(s.adbKeys.userId, accountIds));
    await d.delete(s.passwordResetTokens).where(inArray(s.passwordResetTokens.userId, accountIds));
    await d.delete(s.deviceBookings).where(inArray(s.deviceBookings.userId, accountIds));
    await d.delete(s.bookingSeries).where(inArray(s.bookingSeries.userId, accountIds));
    await d.delete(s.deviceQueue).where(inArray(s.deviceQueue.userId, accountIds));
    await d.update(s.users).set({ teamId: null }).where(inArray(s.users.id, accountIds));
    for (const id of accountIds) {
      try {
        await d.delete(s.users).where(eq(s.users.id, id));
      } catch {
        // audit_logs / app_settings keep a NO ACTION reference — keep the row
        // as evidence, but make it unusable and hidden.
        await d
          .update(s.users)
          .set({ isActive: false, passwordHash: null, deletedAt: new Date(), updatedAt: new Date() })
          .where(eq(s.users.id, id));
      }
    }
  }

  const teamRows = await d
    .select({ id: s.teams.id })
    .from(s.teams)
    .where(and(like(s.teams.name, `${PREFIX}%`), notLike(s.teams.name, `${GUI_PREFIX}%`)));
  const teamIds: string[] = teamRows.map((t: any) => t.id);
  if (teamIds.length) {
    // A real account an admin scenario may have moved into an e2e team.
    await d.update(s.users).set({ teamId: null }).where(inArray(s.users.teamId, teamIds));
    await d.update(s.devicePools).set({ teamId: null }).where(inArray(s.devicePools.teamId, teamIds));
  }
  const poolRows = await d
    .select({ id: s.devicePools.id })
    .from(s.devicePools)
    .where(and(like(s.devicePools.name, `${PREFIX}%`), notLike(s.devicePools.name, `${GUI_PREFIX}%`)));
  const poolIds: string[] = poolRows.map((p: any) => p.id);
  if (poolIds.length) await d.delete(s.devicePools).where(inArray(s.devicePools.id, poolIds));
  if (teamIds.length) await d.delete(s.teams).where(inArray(s.teams.id, teamIds));
}

/** Final teardown for a test file: clean up, then release the DB pool. */
export async function teardown() {
  try {
    await cleanup();
  } finally {
    await closeDatabase?.().catch(() => undefined);
    db = undefined;
  }
}
