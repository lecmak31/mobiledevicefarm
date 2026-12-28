import { and, eq, isNull, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/client.js';
import { devices, devicePools, users } from '../db/schema.js';

/**
 * Device visibility.
 *
 * One sentence from which the rest follows: you see a device if it's in the
 * shared pool or your team's pool. An admin sees everything.
 *
 * A pool is the unit of access, a booking the unit of time — deliberately
 * separate. STF merged the two into "groups" and ended up with four group
 * classes and seven time variants that are hard to make sense of.
 *
 * A freshly connected phone has no pool, and quarantine follows from that:
 * nobody sees it until an admin decides who it belongs to. No separate
 * "pending" state is needed — the lack of an assignment itself means "not
 * known yet".
 */

export interface Viewer {
  sub: string;
  role: string;
  teamId?: string | null;
}

/**
 * Fills the viewer's scope with the team read from the DB.
 *
 * The team is deliberately not in the token: moving someone to another team
 * should take effect immediately, not after their token expires. This matters
 * especially for API tokens, which live for months — otherwise a token issued
 * a year ago would bypass today's team split.
 *
 * The cost is one primary-key read per device-related request.
 */
export async function resolveViewer(user: {
  sub: string;
  role: string;
}): Promise<Viewer> {
  const [row] = await db
    .select({ teamId: users.teamId })
    .from(users)
    .where(eq(users.id, user.sub))
    .limit(1);

  return { sub: user.sub, role: user.role, teamId: row?.teamId ?? null };
}

export function isAdminRole(role: string): boolean {
  return role === 'admin' || role === 'super-admin';
}

/**
 * SQL condition narrowing devices to the visible ones.
 *
 * Returns undefined for an admin — no condition, not a "true" condition, so the
 * query stays exactly as it was.
 */
export function visibleDevicesCondition(viewer: Viewer): SQL | undefined {
  if (isAdminRole(viewer.role)) return undefined;

  const shared = isNull(devicePools.teamId);
  return viewer.teamId
    ? or(shared, eq(devicePools.teamId, viewer.teamId))
    : shared;
}

/**
 * The visibility rule itself, for a device whose pool is already known.
 *
 * Kept as one function so every place that decides "can this person see this
 * phone" - the API lookups below and the SSE stream - applies the same rule.
 */
export function canSeeDevice(
  viewer: { role: string; teamId?: string | null },
  device: { poolId: string | null; poolTeamId: string | null }
): boolean {
  if (isAdminRole(viewer.role)) return true;
  // No pool - the device is in quarantine, visible only to an admin.
  if (!device.poolId) return false;
  const shared = device.poolTeamId === null;
  const ownTeam = viewer.teamId != null && device.poolTeamId === viewer.teamId;
  return shared || ownTeam;
}

/**
 * The device visible to this person, or null.
 *
 * Null means "no such device" from the caller's point of view — and that's how
 * it should be reported outward. Distinguishing "doesn't exist" from "exists,
 * but not for you" would reveal the contents of someone else's shelf.
 */
export async function findVisibleDevice(viewer: Viewer, serial: string) {
  const [row] = await db
    .select({ device: devices, poolTeamId: devicePools.teamId })
    .from(devices)
    .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
    .where(eq(devices.serial, serial))
    .limit(1);

  if (!row) return null;
  return canSeeDevice(viewer, { poolId: row.device.poolId, poolTeamId: row.poolTeamId }) ? row.device : null;
}

/** The same by id — used by bookings. */
export async function findVisibleDeviceById(viewer: Viewer, deviceId: string) {
  const [row] = await db
    .select({ serial: devices.serial })
    .from(devices)
    .where(eq(devices.id, deviceId))
    .limit(1);

  return row ? findVisibleDevice(viewer, row.serial) : null;
}

/**
 * Condition for device lists.
 *
 * The query must join the pools table (`leftJoin`), because the condition
 * refers to it. No-pool is excluded here explicitly: `leftJoin` leaves NULLs,
 * and a NULL fails the comparison, so the device would vanish "by accident".
 * Better to have quarantine visible in the code as a decision.
 */
export function listVisibilityCondition(viewer: Viewer): SQL {
  // An admin gets an always-true condition rather than no condition: the caller
  // can then drop it into any query without branching, and `where(undefined)`
  // won't break the query.
  if (isAdminRole(viewer.role)) return sql`true`;

  const shared = isNull(devicePools.teamId);
  const range = viewer.teamId
    ? or(shared, eq(devicePools.teamId, viewer.teamId))
    : shared;

  return and(isNotNull(devices.poolId), range) as SQL;
}
