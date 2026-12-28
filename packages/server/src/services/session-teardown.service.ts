import { eq, and } from 'drizzle-orm';
import { db } from '../db/client.js';
import { devices, deviceSessions } from '../db/schema.js';
import { iosProviderPost, runIosCleanup } from './ios-cleanup.service.js';
import { restoreIosAccessibility } from './ios-accessibility.service.js';
import { finishLogcatCapture, finishActionCapture, finishIosCrashCapture } from './artifact.service.js';
import { env } from '../config/env.js';
import {
  runDeviceCleanup,
  restoreAccessibility,
  type CleanupReport,
} from './cleanup.service.js';
import { deviceUrl } from '../provider-url.js';

/**
 * Disconnects stream viewers on the provider.
 *
 * Control goes over a WebSocket straight to the provider, and the ticket only
 * guards establishing the connection. Without this, a stray preview window that
 * nobody closed kept controlling the phone after the session was released.
 * Called at every session end; the old window can't open a new connection, since
 * `/stream-ticket` only issues a ticket to the owner of the active session.
 */
export async function disconnectViewers(serial: string): Promise<void> {
  try {
    await fetch(`${deviceUrl(env.PROVIDER_API_URL, serial)}/stream/disconnect`, {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Provider unreachable — the session is closed in the DB regardless.
  }
}

/**
 * Closes the remote ADB bridge at session end (timeout/booking/admin).
 *
 * Without this the bridge stayed open after someone else took over the phone —
 * the previous developer still had a shell via the old keys. `DELETE /control`
 * handles that case separately; here we cover the remaining ends (idle/booking).
 */
export async function stopRemoteDebug(serial: string): Promise<void> {
  try {
    await fetch(`${deviceUrl(env.PROVIDER_API_URL, serial)}/remote-debug/disable`, {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Provider unreachable — the session is closed in the DB regardless.
  }
}

/**
 * Closes the WebView DevTools inspector at session end — drops the CDP
 * connection and the `adb forward` to the debuggable WebView, so the next holder
 * of the phone doesn't inherit an open channel into the previous app.
 */
export async function stopInspect(serial: string): Promise<void> {
  try {
    await fetch(`${deviceUrl(env.PROVIDER_API_URL, serial)}/inspect/disable`, {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
    });
    // Full DevTools too: the next holder must not inherit an open JS console.
    await fetch(`${deviceUrl(env.PROVIDER_API_URL, serial)}/inspect/devtools/close`, {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Provider unreachable — the session is closed in the DB regardless.
  }
}

/**
 * Device teardown after a session.
 *
 * A session ends in four ways: release by the user, forced release by an admin,
 * the idle timeout, and takeover by a booking. The phone doesn't know which case
 * it is — for the next person it should look the same.
 *
 * Each path used to do something different: release cleaned up everything, a
 * booking only uninstalled apps, and the idle timeout did NOTHING. The effect
 * showed in practice — a video left playing in a session ran all night exactly
 * when nobody was there to notice.
 *
 * The steps are independent: one failing doesn't abort the rest, because a
 * partially cleaned phone is better than one not cleaned at all.
 */

export interface TeardownResult {
  cleanup: CleanupReport | null;
  restoredAccessibility: string[] | null;
}

export async function teardownDevice(options: {
  serial: string;
  sessionId: string;
  deviceId: string;
  providerId: string | null;
  metadata: Record<string, unknown> | null;
  platform?: string;
}): Promise<TeardownResult> {
  const { serial, sessionId, deviceId, providerId, metadata } = options;

  const platform = options.platform ?? (await db.select({ platform: devices.platform })
    .from(devices).where(eq(devices.id, deviceId)).limit(1))[0]?.platform;
  if (platform === 'ios') {
    // First we cut off the preview (video + audio): an open window must not see
    // a phone that's no longer anyone's. iOS control is guarded separately by the session guard.
    await iosProviderPost(serial, '/stream/disconnect').catch(() => undefined);
    await iosProviderPost(serial, '/record/abort').catch(() => undefined);
    await finishActionCapture(serial, sessionId, deviceId, providerId).catch(() => undefined);
    // This session's crashes (crash reports that arrived since acquisition).
    const crashBaseline = Array.isArray(metadata?.crashBaseline) ? metadata.crashBaseline as string[] : null;
    await finishIosCrashCapture(serial, sessionId, deviceId, providerId, crashBaseline).catch(() => undefined);
    const baseline = Array.isArray(metadata?.appBaseline) ? metadata.appBaseline as string[] : null;
    const cleanup = await runIosCleanup(serial, baseline).catch(() => null);
    const restoredAccessibility = await restoreIosAccessibility(serial, metadata?.iosAccessibilityBaseline);
    return { cleanup, restoredAccessibility };
  }

  // First we cut off control: an open preview window must not touch a phone that
  // just stopped being anyone's. And we close the remote ADB bridge so the
  // previous developer has no shell to a phone already taken by someone else.
  await disconnectViewers(serial);
  await stopRemoteDebug(serial);
  await stopInspect(serial);

  // We close the log and action log BEFORE cleanup: uninstalling apps itself
  // generates entries there's no reason to append to the tester's work trail.
  await finishLogcatCapture(serial, sessionId, deviceId, providerId).catch(
    () => undefined
  );
  await finishActionCapture(serial, sessionId, deviceId, providerId).catch(
    () => undefined
  );

  const baseline = (metadata?.packageBaseline as string[] | undefined) ?? null;
  const cleanup = await runDeviceCleanup(serial, baseline).catch(() => null);

  // A phone that talks, with enlarged fonts, is a puzzle for the next person,
  // not a setting they asked for.
  const restoredAccessibility = await restoreAccessibility(
    serial,
    (metadata?.a11yBaseline as never) ?? null
  ).catch(() => null);

  return { cleanup, restoredAccessibility };
}

/**
 * Release every device a user is still holding.
 *
 * Called on logout: leaving the phone screen without pressing Release (or just
 * logging out) left the session `active`, so the device stayed "busy by me" —
 * on an immediate re-login the person saw their own phone as taken and, since a
 * busy device isn't takeable from the list, couldn't get back in. Logging out
 * ends the work, so the phones go back to the pool: each runs the full teardown
 * (cleanup, accessibility restore), its session ends and it returns online.
 */
export async function releaseSessionsForUser(userId: string): Promise<void> {
  const rows = await db
    .select({ session: deviceSessions, device: devices })
    .from(deviceSessions)
    .innerJoin(devices, eq(deviceSessions.deviceId, devices.id))
    .where(and(eq(deviceSessions.userId, userId), eq(deviceSessions.status, 'active')));

  for (const { session, device } of rows) {
    try {
      await teardownDevice({
        serial: device.serial,
        sessionId: session.id,
        deviceId: device.id,
        providerId: device.providerId,
        metadata: session.metadata,
        platform: device.platform,
      });
    } catch {
      // Best effort — a failed cleanup must not keep the session (and the device) stuck.
    }
    const now = new Date();
    await db
      .update(deviceSessions)
      .set({
        status: 'ended',
        endedAt: now,
        durationSecs: Math.floor((now.getTime() - session.startedAt.getTime()) / 1000),
      })
      .where(eq(deviceSessions.id, session.id));
    await db
      .update(devices)
      .set({ status: 'online', updatedAt: now })
      .where(eq(devices.id, device.id));
  }
}
