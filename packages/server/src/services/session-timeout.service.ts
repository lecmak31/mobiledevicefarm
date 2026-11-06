import { and, eq, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { deviceSessions, devices } from '../db/schema.js';
import { env } from '../config/env.js';
import { teardownDevice } from './session-teardown.service.js';
import { writeAuditLog } from './audit.service.js';

/**
 * Expiry of idle sessions.
 *
 * The timeout used to count from `startedAt`, so a session died after
 * SESSION_TIMEOUT_MINS regardless of whether anyone was using it. A 40-minute
 * debugging session was cut off halfway and looked exactly like a failure. So we
 * count from the last activity — like STF, which extends the lease on every user
 * action (`group.keepalive()` in `connect.js`).
 *
 * Extracted from `app.ts`, where it was pasted into a block skipped in tests —
 * meaning the rule that decides when devices are taken away from people had no
 * test at all.
 */

/** What counts as a trace of work. Previewing without touching anything isn't work. */
export type ActivitySource = 'api' | 'input' | 'adb';

export async function touchSessionActivity(
  deviceId: string,
  when: Date = new Date()
): Promise<void> {
  await db
    .update(deviceSessions)
    .set({ lastActivityAt: when })
    .where(
      and(eq(deviceSessions.deviceId, deviceId), eq(deviceSessions.status, 'active'))
    );
}

/** The same, when all we have is the serial number rather than the row id. */
export async function touchSessionActivityBySerial(
  serial: string,
  when: Date = new Date()
): Promise<void> {
  await db
    .update(deviceSessions)
    .set({ lastActivityAt: when })
    .where(
      and(
        eq(deviceSessions.status, 'active'),
        eq(
          deviceSessions.deviceId,
          sql`(select ${devices.id} from ${devices} where ${devices.serial} = ${serial})`
        )
      )
    );
}

/**
 * Closes sessions where nothing is happening and returns the devices to the pool.
 *
 * Returns the number of closed sessions.
 */
export async function expireIdleSessions(
  timeoutMins: number = env.SESSION_TIMEOUT_MINS,
  now: Date = new Date()
): Promise<number> {
  const threshold = new Date(now.getTime() - timeoutMins * 60 * 1000);

  const idle = await db
    .select({
      id: deviceSessions.id,
      deviceId: deviceSessions.deviceId,
      userId: deviceSessions.userId,
      startedAt: deviceSessions.startedAt,
      metadata: deviceSessions.metadata,
      serial: devices.serial,
      providerId: devices.providerId,
      platform: devices.platform,
    })
    .from(deviceSessions)
    .innerJoin(devices, eq(devices.id, deviceSessions.deviceId))
    .where(
      and(
        eq(deviceSessions.status, 'active'),
        lt(deviceSessions.lastActivityAt, threshold)
      )
    );

  let expired = 0;
  for (const session of idle) {
    const finish = async (executor: Pick<typeof db, 'select' | 'update'>) => {
      // Expiry may have raced with a manual release or fresh activity.
      const [current] = await executor.select().from(deviceSessions).where(and(
        eq(deviceSessions.id, session.id), eq(deviceSessions.status, 'active'),
        lt(deviceSessions.lastActivityAt, threshold),
      )).limit(1);
      if (!current) return false;
      /**
       * The session expired on its own — the phone must be torn down the same
       * way as on a manual release.
       *
       * This path used to only flip the status in the database. The phone was left
       * with apps open and a video playing — which hurts most here, because idle
       * expiry happens exactly when nobody is left to notice.
       */
      const closing = await teardownDevice({
        serial: session.serial,
        sessionId: session.id,
        deviceId: session.deviceId,
        providerId: session.providerId,
        // An accessibility change may have saved a snapshot after the session lookup.
        metadata: current.metadata,
        platform: session.platform,
      }).catch(() => ({ cleanup: null, restoredAccessibility: null }));

      await executor
        .update(deviceSessions)
        .set({
          status: 'timed_out',
          endedAt: now,
          metadata: {
            ...(current.metadata ?? {}),
            ...(closing.cleanup ? { cleanup: closing.cleanup } : {}),
            ...(closing.restoredAccessibility?.length
              ? { restoredAccessibility: closing.restoredAccessibility }
              : {}),
          },
          // Without this, sessions closed by the timeout had no duration and fell
          // out of the usage statistics.
          durationSecs: Math.floor(
            (now.getTime() - session.startedAt.getTime()) / 1000
          ),
        })
        .where(eq(deviceSessions.id, session.id));

      await executor
        .update(devices)
        .set({ status: 'online', updatedAt: now })
        .where(eq(devices.id, session.deviceId));

      // Audit trail: someone whose phone the farm took away can check why and when.
      await writeAuditLog({
        userId: session.userId,
        action: 'device.session.timeout',
        resourceType: 'device',
        resourceId: session.serial,
        details: {
          idleMinutes: timeoutMins,
          stopped: closing.cleanup?.stopped ?? [],
        },
      }).catch(() => undefined);
      return true;
    };
    if (session.platform === 'ios') {
      if (await db.transaction(async tx => {
        await tx.select({ id: devices.id }).from(devices).where(eq(devices.id, session.deviceId)).for('no key update');
        return finish(tx);
      })) expired++;
    } else if (await finish(db)) expired++;
  }

  return expired;
}
