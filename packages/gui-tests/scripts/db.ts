/**
 * Test-data helper for the GUI suite — runs OUTSIDE Playwright, under the
 * server's tsx (see support/db-cli.ts), so it can import server modules
 * directly. Commands:
 *
 *   setup <runId> <outDir> <baseURL>  accounts, teams, pools, fake devices, storage states
 *   heartbeat <runId>                 keeps the fake "online" devices online (long-running)
 *   teardown                          removes everything prefixed e2e-gui- / E2E-GUI-
 *   exec <json>                       small one-off mutations used by individual specs
 *   settings-dump                     prints every app_settings row (key, value, updated_at, updated_by)
 *   settings-snapshot <file>          writes that dump to a file (refuses to overwrite one)
 *   settings-restore <file>           puts app_settings back EXACTLY as in the file
 *
 * The settings trio exists because the FarmSettings form PATCHes every key and
 * the settings specs flip farm-wide toggles: a run must leave app_settings as it
 * found it, row for row, including updated_at/updated_by.
 *
 * Everything is prefixed so it never collides with real farm data or with
 * packages/e2e (which owns plain e2e- / E2E-). Real phones are never touched.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { db, closeDatabase } from '../../server/src/db/client.js';
import * as s from '../../server/src/db/schema.js';
import { registerUser, generateRefreshToken } from '../../server/src/services/auth.service.js';
import { eq, like, inArray, and, ne, or, sql } from '../../server/node_modules/drizzle-orm/index.js';

const USER_PREFIX = 'e2e-gui-';
const DEVICE_PREFIX = 'E2E-GUI-';
/** Real phones on this farm — guarded so a typo can never put them in a test. */
const PROTECTED_SERIALS = new Set(['RZCW82JZ5EK', '00008150-001131CA1AE1401C']);

export const DEVICES = {
  pixel: 'E2E-GUI-PIXEL',
  galaxy: 'E2E-GUI-GALAXY',
  iphone: 'E2E-GUI-IPHONE',
  teamB: 'E2E-GUI-TEAMB',
  offline: 'E2E-GUI-OFFLINE',
  retired: 'E2E-GUI-RETIRED',
  /** No pool — the admin pools spec assigns and removes it. */
  spare: 'E2E-GUI-SPARE',
  /** No pool, silent for hours — raises an alert only an admin may see. */
  quarantine: 'E2E-GUI-QUARANTINE',
} as const;
const ONLINE = [DEVICES.pixel, DEVICES.galaxy, DEVICES.iphone, DEVICES.teamB];

function password(): string {
  // Long, random, passes the farm policy (12+ chars, not on the obvious list).
  return `Gui-${randomBytes(12).toString('base64url')}-9a`;
}

async function createUser(runId: string, key: string, role: string, teamId: string | null, mustChange = false) {
  const email = `${USER_PREFIX}${runId}-${key}@example.com`;
  const name = `${USER_PREFIX}${runId}-${key}`;
  const pwd = password();
  const u = await registerUser(email, name, pwd, role as never, mustChange);
  await db.update(s.users).set({ teamId }).where(eq(s.users.id, u.id));
  const [row] = await db.select().from(s.users).where(eq(s.users.id, u.id));
  return { id: u.id, email, name, password: pwd, role, mustChangePassword: mustChange, passwordChangedAt: row.passwordChangedAt };
}

function storageState(baseURL: string, user: { id: string; email: string; role: string; passwordChangedAt: Date }) {
  // Same claims loginUser() puts in the refresh token; minting it here instead
  // of POST /auth/login keeps the suite clear of the 10/min credential limit.
  const token = generateRefreshToken({
    sub: user.id,
    email: user.email,
    role: user.role as never,
    mustChangePassword: false,
    pca: Math.floor(user.passwordChangedAt.getTime() / 1000),
  });
  const host = new URL(baseURL).hostname;
  return {
    cookies: [
      {
        name: 'mdf_refresh_token',
        value: token,
        domain: host,
        path: '/api/v1/auth',
        expires: Math.floor(Date.now() / 1000) + 6 * 3600,
        httpOnly: true,
        secure: false,
        sameSite: 'Lax' as const,
      },
    ],
    // Force EN + light so screens are deterministic regardless of the OS.
    origins: [
      {
        origin: new URL(baseURL).origin,
        localStorage: [
          { name: 'mdf.language', value: 'en' },
          { name: 'mdf.theme', value: 'light' },
        ],
      },
    ],
  };
}

async function device(serial: string, values: Partial<typeof s.devices.$inferInsert>) {
  if (PROTECTED_SERIALS.has(serial) || !serial.startsWith(DEVICE_PREFIX)) {
    throw new Error(`refusing to write non-test device ${serial}`);
  }
  const row = {
    serial,
    platform: 'android',
    model: 'E2E Phone',
    manufacturer: 'e2e',
    osVersion: '14',
    sdkVersion: '34',
    abi: 'arm64-v8a',
    displayWidth: 1080,
    displayHeight: 2400,
    formFactor: 'phone',
    status: 'online',
    // Unroutable on purpose: the preview fails fast instead of reaching a provider.
    streamUrl: 'ws://127.0.0.1:1',
    lastHeartbeat: new Date(),
    batteryLevel: 87,
    batteryPowered: true,
    batteryTemperature: 29,
    storageUsedPercent: 40,
    tags: [],
    metadata: {},
    ...values,
  };
  await db.insert(s.devices).values(row).onConflictDoUpdate({ target: s.devices.serial, set: row });
}

async function setup(runId: string, outDir: string, baseURL: string) {
  await teardown();

  const [teamA] = await db.insert(s.teams).values({ name: `${USER_PREFIX}${runId}-team-a`, description: 'GUI suite' }).returning();
  const [teamB] = await db.insert(s.teams).values({ name: `${USER_PREFIX}${runId}-team-b`, description: 'GUI suite' }).returning();
  const [shared] = await db.insert(s.devicePools).values({ name: `${USER_PREFIX}${runId}-shared`, teamId: null }).returning();
  const [poolB] = await db.insert(s.devicePools).values({ name: `${USER_PREFIX}${runId}-pool-b`, teamId: teamB.id }).returning();

  await device(DEVICES.pixel, { model: 'Pixel 8', manufacturer: 'Google', marketName: 'Pixel 8', poolId: shared.id });
  await device(DEVICES.galaxy, { model: 'SM-S911B', manufacturer: 'samsung', marketName: 'Galaxy S23', osVersion: '13', sdkVersion: '33', poolId: shared.id });
  await device(DEVICES.iphone, {
    platform: 'ios', model: 'iPhone15,2', manufacturer: 'Apple', marketName: 'iPhone 14 Pro',
    osVersion: '17.5', sdkVersion: null, abi: null, displayWidth: 393, displayHeight: 852,
    streamUrl: 'http://127.0.0.1:1/mjpeg', poolId: shared.id,
  });
  await device(DEVICES.teamB, { model: 'Team B Phone', poolId: poolB.id });
  await device(DEVICES.offline, { model: 'Offline Phone', status: 'offline', lastHeartbeat: new Date(Date.now() - 3600_000), poolId: shared.id });
  await device(DEVICES.retired, {
    model: 'Retired Phone', status: 'offline', lastHeartbeat: new Date(Date.now() - 86400_000),
    retiredAt: new Date(), poolId: shared.id,
  });

  await device(DEVICES.spare, { model: 'Spare Phone', status: 'offline', lastHeartbeat: new Date(Date.now() - 3600_000), poolId: null });
  await device(DEVICES.quarantine, { model: 'Quarantine Phone', status: 'offline', lastHeartbeat: new Date(Date.now() - 3 * 3600_000), poolId: null });

  const users = {
    admin: await createUser(runId, 'admin', 'admin', null),
    lead: await createUser(runId, 'lead', 'team-lead', teamA.id),
    tester: await createUser(runId, 'tester', 'tester', teamA.id),
    viewer: await createUser(runId, 'viewer', 'viewer', teamA.id),
    // Used by the UI login specs (real POST /auth/login).
    login: await createUser(runId, 'login', 'tester', teamA.id),
    forced: await createUser(runId, 'forced', 'tester', teamA.id, true),
  };

  // One finished session per account with a logcat artifact, plus feedback —
  // so the artifacts and feedback screens have known rows to filter.
  const devRows = await db.select({ id: s.devices.id, serial: s.devices.serial }).from(s.devices).where(inArray(s.devices.serial, [DEVICES.pixel, DEVICES.galaxy]));
  const idOf = (serial: string) => devRows.find((d) => d.serial === serial)!.id;
  const hourAgo = new Date(Date.now() - 3600_000);
  const [testerSession] = await db.insert(s.deviceSessions).values({
    deviceId: idOf(DEVICES.pixel), userId: users.tester.id, status: 'ended', usageType: 'manual',
    startedAt: hourAgo, endedAt: new Date(hourAgo.getTime() + 600_000),
  }).returning();
  const [adminSession] = await db.insert(s.deviceSessions).values({
    deviceId: idOf(DEVICES.galaxy), userId: users.admin.id, status: 'ended', usageType: 'manual',
    startedAt: hourAgo, endedAt: new Date(hourAgo.getTime() + 300_000),
  }).returning();
  await db.insert(s.sessionArtifacts).values([
    { sessionId: testerSession.id, deviceId: idOf(DEVICES.pixel), kind: 'logcat', providerId: 'e2e-gui-fake-provider', sizeBytes: 12_345, lineCount: 321 },
    { sessionId: adminSession.id, deviceId: idOf(DEVICES.galaxy), kind: 'logcat', providerId: 'e2e-gui-fake-provider', sizeBytes: 54_321, lineCount: 987 },
  ]);
  await db.insert(s.sessionFeedback).values({
    sessionId: testerSession.id, deviceSerial: DEVICES.pixel, userId: users.tester.id, userEmail: users.tester.email,
    rating: 2, comment: `e2e-gui-${runId} feedback: preview was slow`, status: 'new',
  });

  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  for (const key of ['admin', 'lead', 'tester', 'viewer'] as const) {
    const file = path.join(outDir, `${key}.json`);
    writeFileSync(file, JSON.stringify(storageState(baseURL, users[key]), null, 2), { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  const out = {
    runId,
    teams: { a: { id: teamA.id, name: teamA.name }, b: { id: teamB.id, name: teamB.name } },
    pools: { shared: { id: shared.id, name: shared.name }, b: { id: poolB.id, name: poolB.name } },
    devices: DEVICES,
    users: Object.fromEntries(
      Object.entries(users).map(([k, u]) => [k, { id: u.id, email: u.email, name: u.name, password: u.password, role: u.role }])
    ),
  };
  const file = path.join(outDir, 'env.json');
  writeFileSync(file, JSON.stringify(out, null, 2), { mode: 0o600 });
  chmodSync(file, 0o600);
  console.log(`setup ok: ${Object.keys(users).length} accounts, ${Object.keys(DEVICES).length} fake devices`);
}

async function heartbeat() {
  // The server marks a device offline after 15 s without a heartbeat and fake
  // rows have no provider. Bump only the timestamp (and revive from offline) —
  // never overwrite 'busy', which an acquired session sets.
  const started = Date.now();
  const parent = process.ppid;
  const tick = async () => {
    await db.update(s.devices).set({ lastHeartbeat: new Date() }).where(inArray(s.devices.serial, ONLINE));
    await db
      .update(s.devices)
      .set({ status: 'online' })
      .where(and(inArray(s.devices.serial, ONLINE), eq(s.devices.status, 'offline')));
  };
  for (;;) {
    // Hard stops: parent gone (runner crashed) or 45 min elapsed.
    try { process.kill(parent, 0); } catch { break; }
    if (Date.now() - started > 45 * 60_000) break;
    await tick().catch((e) => console.error('heartbeat failed', e?.message));
    await new Promise((r) => setTimeout(r, 4000));
  }
}

async function teardown() {
  const devs = await db.select({ id: s.devices.id }).from(s.devices).where(like(s.devices.serial, `${DEVICE_PREFIX}%`));
  const deviceIds = devs.map((d) => d.id);
  const accts = await db.select({ id: s.users.id }).from(s.users).where(like(s.users.email, `${USER_PREFIX}%`));
  const userIds = accts.map((u) => u.id);

  const sessionsWhere = [
    deviceIds.length ? inArray(s.deviceSessions.deviceId, deviceIds) : undefined,
    userIds.length ? inArray(s.deviceSessions.userId, userIds) : undefined,
  ].filter(Boolean);
  if (sessionsWhere.length) {
    const sessions = await db.select({ id: s.deviceSessions.id }).from(s.deviceSessions).where(or(...(sessionsWhere as never[])));
    const sessionIds = sessions.map((x) => x.id);
    if (sessionIds.length) {
      await db.delete(s.sessionFeedback).where(inArray(s.sessionFeedback.sessionId, sessionIds));
      await db.delete(s.sessionArtifacts).where(inArray(s.sessionArtifacts.sessionId, sessionIds));
      await db.delete(s.deviceSessions).where(inArray(s.deviceSessions.id, sessionIds));
    }
  }
  if (deviceIds.length) {
    await db.delete(s.deviceAlerts).where(inArray(s.deviceAlerts.deviceId, deviceIds));
    await db.delete(s.sessionArtifacts).where(inArray(s.sessionArtifacts.deviceId, deviceIds));
    await db.delete(s.deviceBookings).where(inArray(s.deviceBookings.deviceId, deviceIds));
    await db.delete(s.bookingSeries).where(inArray(s.bookingSeries.deviceId, deviceIds));
    await db.delete(s.deviceQueue).where(inArray(s.deviceQueue.deviceId, deviceIds));
    await db.delete(s.devices).where(inArray(s.devices.id, deviceIds));
  }

  let deleted = 0;
  let deactivated = 0;
  if (userIds.length) {
    await db.delete(s.sessionFeedback).where(inArray(s.sessionFeedback.userId, userIds));
    await db.delete(s.accessTokens).where(inArray(s.accessTokens.userId, userIds));
    await db.delete(s.adbKeys).where(inArray(s.adbKeys.userId, userIds));
    await db.delete(s.passwordResetTokens).where(inArray(s.passwordResetTokens.userId, userIds));
    await db.delete(s.deviceBookings).where(inArray(s.deviceBookings.userId, userIds));
    await db.delete(s.bookingSeries).where(inArray(s.bookingSeries.userId, userIds));
    await db.delete(s.deviceQueue).where(inArray(s.deviceQueue.userId, userIds));
    await db.update(s.users).set({ teamId: null }).where(inArray(s.users.id, userIds));
    for (const id of userIds) {
      try {
        await db.delete(s.users).where(eq(s.users.id, id));
        deleted++;
      } catch {
        // audit_logs / app_settings keep a NO ACTION reference — keep the row,
        // but make it unusable and hide it from the admin list.
        await db
          .update(s.users)
          .set({ isActive: false, passwordHash: null, deletedAt: new Date(), updatedAt: new Date() })
          .where(eq(s.users.id, id));
        deactivated++;
      }
    }
  }

  // Pools/teams created by the suite itself or through the admin UI specs.
  const teamRows = await db.select({ id: s.teams.id }).from(s.teams).where(like(s.teams.name, `${USER_PREFIX}%`));
  const teamIds = teamRows.map((t) => t.id);
  if (teamIds.length) {
    await db.update(s.users).set({ teamId: null }).where(inArray(s.users.teamId, teamIds));
    await db.update(s.devicePools).set({ teamId: null }).where(inArray(s.devicePools.teamId, teamIds));
  }
  const poolRows = await db.select({ id: s.devicePools.id }).from(s.devicePools).where(like(s.devicePools.name, `${USER_PREFIX}%`));
  if (poolRows.length) {
    const poolIds = poolRows.map((p) => p.id);
    await db.update(s.devices).set({ poolId: null }).where(and(inArray(s.devices.poolId, poolIds), like(s.devices.serial, `${DEVICE_PREFIX}%`)));
    await db.delete(s.devicePools).where(inArray(s.devicePools.id, poolIds));
  }
  if (teamIds.length) await db.delete(s.teams).where(inArray(s.teams.id, teamIds));

  console.log(`teardown ok: ${deviceIds.length} devices, ${deleted} accounts deleted, ${deactivated} deactivated`);
}

/** Small mutations specs need mid-run. Kept to a closed list on purpose. */
async function exec(raw: string) {
  const cmd = JSON.parse(raw) as { op: string; serial?: string; email?: string };
  if (cmd.serial && (!cmd.serial.startsWith(DEVICE_PREFIX) || PROTECTED_SERIALS.has(cmd.serial))) {
    throw new Error(`refusing to touch ${cmd.serial}`);
  }
  if (cmd.email && !cmd.email.startsWith(USER_PREFIX)) throw new Error(`refusing to touch ${cmd.email}`);
  switch (cmd.op) {
    case 'end-sessions': {
      // Close any session left on a fake device so the next spec starts clean.
      const [d] = await db.select({ id: s.devices.id }).from(s.devices).where(eq(s.devices.serial, cmd.serial!));
      if (d) {
        await db
          .update(s.deviceSessions)
          .set({ status: 'ended', endedAt: new Date() })
          .where(and(eq(s.deviceSessions.deviceId, d.id), eq(s.deviceSessions.status, 'active')));
        await db.update(s.devices).set({ status: 'online' }).where(and(eq(s.devices.id, d.id), ne(s.devices.status, 'offline')));
      }
      break;
    }
    case 'unretire':
      await db.update(s.devices).set({ retiredAt: null }).where(eq(s.devices.serial, cmd.serial!));
      break;
    case 'retire':
      await db.update(s.devices).set({ retiredAt: new Date(), status: 'offline' }).where(eq(s.devices.serial, cmd.serial!));
      break;
    case 'set-health': {
      if (!cmd.serial) throw new Error('set-health needs a serial');
      // Battery/temperature of a fake device, so the alert thresholds have something to judge.
      const h = cmd as unknown as { batteryLevel?: string; batteryPowered?: string; batteryTemperature?: string };
      await db
        .update(s.devices)
        .set({
          ...(h.batteryLevel !== undefined ? { batteryLevel: Number(h.batteryLevel) } : {}),
          ...(h.batteryPowered !== undefined ? { batteryPowered: h.batteryPowered === 'true' } : {}),
          ...(h.batteryTemperature !== undefined ? { batteryTemperature: Number(h.batteryTemperature) } : {}),
        })
        .where(eq(s.devices.serial, cmd.serial!));
      break;
    }
    default:
      throw new Error(`unknown op ${cmd.op}`);
  }
  console.log(`exec ok: ${cmd.op}`);
}

// ---------------------------------------------------------------------------
// Farm settings snapshot / exact restore
// ---------------------------------------------------------------------------

interface SettingsRow {
  key: string;
  /** jsonb rendered by Postgres (canonical), so a byte comparison is meaningful. */
  value: string;
  /** timestamptz as text — keeps microseconds, which a JS Date would drop. */
  updatedAt: string;
  updatedBy: string | null;
}

async function settingsRows(): Promise<SettingsRow[]> {
  const rows = await db.execute<{ key: string; value: string; updated_at: string; updated_by: string | null }>(sql`
    SELECT key, value::text AS value, updated_at::text AS updated_at, updated_by::text AS updated_by
    FROM app_settings ORDER BY key
  `);
  return [...rows].map((r) => ({ key: r.key, value: r.value, updatedAt: r.updated_at, updatedBy: r.updated_by }));
}

async function settingsSnapshot(file: string) {
  // Never overwrite: an existing file is the only record of a run that died
  // before its teardown restored the farm.
  if (existsSync(file)) throw new Error(`settings snapshot ${file} already exists — restore it first`);
  const rows = await settingsRows();
  writeFileSync(file, JSON.stringify({ takenAt: new Date().toISOString(), rows }, null, 2), { mode: 0o600 });
  console.log(`settings snapshot ok: ${rows.length} rows`);
}

async function settingsRestore(file: string) {
  const { rows } = JSON.parse(readFileSync(file, 'utf8')) as { rows: SettingsRow[] };
  await db.transaction(async (tx) => {
    const keys = rows.map((r) => r.key);
    // Rows the run created (the form saves every key) go away — a missing row
    // means "default", which is not the same as a stored copy of the default.
    if (keys.length) {
      await tx.execute(sql`DELETE FROM app_settings WHERE key NOT IN (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`);
    } else {
      await tx.execute(sql`DELETE FROM app_settings`);
    }
    for (const r of rows) {
      await tx.execute(sql`
        INSERT INTO app_settings (key, value, updated_at, updated_by)
        VALUES (${r.key}, ${r.value}::jsonb, ${r.updatedAt}::timestamptz, ${r.updatedBy}::uuid)
        ON CONFLICT (key) DO UPDATE
          SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
      `);
    }
  });
  const now = JSON.stringify(await settingsRows());
  if (now !== JSON.stringify(rows)) throw new Error('settings restore: app_settings still differs from the snapshot');
  console.log(`settings restore ok: ${rows.length} rows`);
}

const [command, ...args] = process.argv.slice(2);
const watchdog = setTimeout(() => {
  console.error(`db.ts ${command}: timed out`);
  process.exit(2);
}, command === 'heartbeat' ? 50 * 60_000 : 90_000);
try {
  if (command === 'setup') await setup(args[0], args[1], args[2]);
  else if (command === 'heartbeat') await heartbeat();
  else if (command === 'teardown') await teardown();
  else if (command === 'exec') await exec(args[0]);
  else if (command === 'settings-dump') console.log(JSON.stringify(await settingsRows(), null, 2));
  else if (command === 'settings-snapshot') await settingsSnapshot(args[0]);
  else if (command === 'settings-restore') await settingsRestore(args[0]);
  else throw new Error(`unknown command ${command}`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  await closeDatabase().catch(() => undefined);
}
