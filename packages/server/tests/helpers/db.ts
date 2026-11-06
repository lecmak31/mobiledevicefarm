import { eq } from 'drizzle-orm';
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

/**
 * Clears the database between tests in foreign-key order (dependent tables
 * first, the tables they reference last).
 *
 * One place, because each test file used to keep its own list and adding
 * device_bookings broke three files at once. Adding a table here is enough.
 */
export async function resetDatabase(): Promise<void> {
  // Short wait: the audit log is written in the onResponse hook, so without this
  // the cleanup can race the write from the previous test.
  await new Promise((r) => setTimeout(r, 50));

  // Alerts hang off devices — they must go first.
  await db.delete(deviceAlerts);
  await db.delete(sessionArtifacts);
  await db.delete(deviceBookings);
  await db.delete(bookingSeries);
  await db.delete(deviceSessions);
  await db.delete(deviceQueue);
  await db.delete(adbKeys);
  await db.delete(accessTokens);
  await db.delete(passwordResetTokens);
  await db.delete(auditLogs);
  await db.delete(devices);
  await db.delete(devicePools);
  await db.delete(appSettings);
  await db.delete(users);
  await db.delete(teams);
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
