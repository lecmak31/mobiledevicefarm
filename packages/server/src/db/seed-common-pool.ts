import { eq, isNull, sql } from 'drizzle-orm';
import { db } from './client.js';
import { devicePools, devices } from './schema.js';

/**
 * The common pool — devices available to all teams.
 *
 * It exists permanently, not just during migration: the farm almost always has a
 * few phones that nobody assigns exclusively, and without such a pool they'd have
 * to be duplicated across every team.
 *
 * On the first run after visibility was introduced, all existing devices land
 * here. A deliberate decision: nothing disappears from anyone overnight, and
 * splitting the fleet across teams can be done later, calmly. The reverse order —
 * quarantine for everything first — would halt the farm until someone manually
 * assigned every phone.
 */
export const COMMON_POOL_NAME = 'Wspólne';

export async function seedCommonPool(): Promise<void> {
  const [existing] = await db
    .select({ id: devicePools.id })
    .from(devicePools)
    .where(eq(devicePools.name, COMMON_POOL_NAME))
    .limit(1);

  if (existing) return;

  const [pool] = await db
    .insert(devicePools)
    .values({
      name: COMMON_POOL_NAME,
      description: 'Urządzenia dostępne dla wszystkich zespołów',
      teamId: null,
    })
    .returning({ id: devicePools.id });

  // Only devices already known. Those that connect later go into quarantine —
  // which is the whole point of this change.
  const assigned = await db
    .update(devices)
    .set({ poolId: pool.id, updatedAt: sql`now()` })
    .where(isNull(devices.poolId))
    .returning({ id: devices.id });

  console.log(
    `Created pool "${COMMON_POOL_NAME}" and assigned ${assigned.length} devices to it`
  );
}
