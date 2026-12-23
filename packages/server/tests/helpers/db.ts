import { eq, getTableName, sql } from 'drizzle-orm';
import { db } from '../../src/db/client.js';
import {
  teams,
  users,
  devicePools,
  devices,
  deviceSessions,
  deviceQueue,
  deviceBookings,
  bookingSeries,
  auditLogs,
  accessTokens,
  adbKeys,
  appSettings,
  sessionArtifacts,
  deviceAlerts,
  passwordResetTokens,
} from '../../src/db/schema.js';

/** Every table the tests write to. Adding a table here is enough. */
const TABLES = [
  deviceAlerts,
  sessionArtifacts,
  deviceBookings,
  bookingSeries,
  deviceSessions,
  deviceQueue,
  adbKeys,
  accessTokens,
  passwordResetTokens,
  auditLogs,
  devices,
  devicePools,
  appSettings,
  users,
  teams,
];

/**
 * Clears the database between tests.
 *
 * One TRUNCATE for all tables, not a DELETE per table: the audit log is written
 * in the onResponse hook, after the previous test already got its response.
 * With separate DELETEs a late audit row could land between clearing
 * audit_logs and clearing users and break the foreign key (it did on CI). A
 * single TRUNCATE takes all the locks at once, so there is no gap to land in.
 *
 * One place, because each test file used to keep its own list and adding
 * device_bookings broke three files at once.
 */
export async function resetDatabase(): Promise<void> {
  // Let the previous test's audit write finish first, so it isn't left
  // waiting on the TRUNCATE lock and then failing in the background.
  await new Promise((r) => setTimeout(r, 50));
  const names = TABLES.map((t) => `"${getTableName(t)}"`).join(', ');
  await db.execute(sql.raw(`TRUNCATE ${names} CASCADE`));
}

/**
 * The common pool for tests.
 *
 * A device with no pool is quarantined and invisible to everyone but an admin —
 * that's the essence of visibility, not a detail. Tests that check something
 * else need a normally visible device, so they drop it into the common pool,
 * just as the farm does after migration.
 */
export async function commonPoolId(): Promise<string> {
  // We look it up by name, not "whichever comes first": a test that creates its
  // own team pools would otherwise get someone else's pool and check something
  // other than it thinks.
  const [existing] = await db
    .select({ id: devicePools.id })
    .from(devicePools)
    .where(eq(devicePools.name, 'Wspólne'))
    .limit(1);
  if (existing) return existing.id;

  const [pool] = await db
    .insert(devicePools)
    .values({ name: 'Wspólne', teamId: null })
    .returning({ id: devicePools.id });
  return pool.id;
}
