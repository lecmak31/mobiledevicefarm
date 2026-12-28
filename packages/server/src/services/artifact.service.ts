import { eq, and, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { sessionArtifacts, deviceSessions, devices, users } from '../db/schema.js';
import { env } from '../config/env.js';
import { getSetting } from './settings.service.js';
import { providerBaseFor } from '../messaging/device-subscriber.js';
import { deviceUrl } from '../provider-url.js';

/**
 * Session artifacts — logcat for now.
 *
 * The file stays on the provider that collected it; the server keeps only a
 * pointer (`providerId` + session id). Same pattern as the rest of the device
 * operations: the server decides, the provider executes and stores.
 *
 * This avoids pushing megabytes through the server or standing up a separate
 * store before we know whether artifacts are even used.
 *
 * None of these functions may break acquiring or releasing a device — an
 * artifact is an extra, not a precondition for work.
 */

const REQUEST_TIMEOUT_MS = 15_000;

export async function startLogcatCapture(
  serial: string,
  sessionId: string
): Promise<void> {
  if (!(await getSetting('artifacts.logcat.enabled'))) return;

  try {
    await fetch(`${deviceUrl(env.PROVIDER_API_URL, serial)}/logcat-capture/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    // Provider unreachable — the session must start even without the log.
  }
}

/**
 * Stops the capture and records a pointer to the artifact.
 *
 * An empty log isn't recorded: an entry promising a file with nothing in it is
 * worse than none — the user downloads and gets nothing.
 */
export async function finishLogcatCapture(
  serial: string,
  sessionId: string,
  deviceId: string,
  providerId: string | null
): Promise<void> {
  if (!(await getSetting('artifacts.logcat.enabled'))) return;

  try {
    const res = await fetch(
      `${deviceUrl(env.PROVIDER_API_URL, serial)}/logcat-capture/stop`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }
    );
    if (!res.ok) return;

    const body = (await res.json()) as {
      result: { sizeBytes: number; lineCount: number; crashCount?: number; crashBytes?: number } | null;
    };
    if (!body.result) return;

    if (body.result.lineCount > 0) {
      await db.insert(sessionArtifacts).values({
        sessionId,
        deviceId,
        kind: 'logcat',
        providerId: providerId ?? 'unknown',
        sizeBytes: body.result.sizeBytes,
        lineCount: body.result.lineCount,
      });
    }

    // Crashes (crash/ANR) caught in the log — a separate pointer, if enabled.
    const crashCount = body.result.crashCount ?? 0;
    if (crashCount > 0 && (await getSetting('artifacts.crash.enabled'))) {
      await db.insert(sessionArtifacts).values({
        sessionId,
        deviceId,
        kind: 'crash',
        providerId: providerId ?? 'unknown',
        sizeBytes: body.result.crashBytes ?? 0,
        lineCount: crashCount,
      });
    }
  } catch {
    // A missing artifact must not get in the way of returning the device.
  }
}

/**
 * iOS crashes (crash reports from the phone) — collected on release from the
 * diff against the snapshot taken at acquisition. Android catches crash/ANR
 * differently (from logcat, see `finishLogcatCapture`); this is the iOS path.
 */
export async function finishIosCrashCapture(
  serial: string,
  sessionId: string,
  deviceId: string,
  providerId: string | null,
  baseline: string[] | null | undefined
): Promise<void> {
  if (!(await getSetting('artifacts.crash.enabled'))) return;
  if (!Array.isArray(baseline)) return; // without a snapshot we don't know what's new

  try {
    const res = await fetch(`${deviceUrl(providerBaseFor(serial), serial)}/crash/collect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, baseline }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return;
    const body = (await res.json()) as { crashCount?: number; crashBytes?: number };
    if (!body.crashCount) return;
    await db.insert(sessionArtifacts).values({
      sessionId,
      deviceId,
      kind: 'crash',
      providerId: providerId ?? 'unknown',
      sizeBytes: body.crashBytes ?? 0,
      lineCount: body.crashCount,
    });
  } catch {
    // An artifact is an extra — it doesn't block releasing the phone.
  }
}

/**
 * Session action log — starts together with the session.
 *
 * Twin of `startLogcatCapture`: the server decides (via a setting), the provider
 * executes and stores. Off by default — see the settings registry and
 * `notes/en/session-recording.md`.
 */
export async function startActionCapture(
  serial: string,
  sessionId: string
): Promise<void> {
  if (!(await getSetting('artifacts.actions.enabled'))) return;

  const redact = Boolean(await getSetting('artifacts.actions.redactPasswords'));

  try {
    // providerBaseFor routes to the right provider (iOS/Android); for Android
    // it returns env.PROVIDER_API_URL anyway — backward compatible.
    await fetch(`${deviceUrl(providerBaseFor(serial), serial)}/recording/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, redact }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    // Provider unreachable — the session must start even without the log.
  }
}

/**
 * Stops the action log and records a pointer. An empty log (zero actions) isn't
 * recorded, same as an empty logcat — an entry promising a file with no content
 * is worse than none.
 */
export async function finishActionCapture(
  serial: string,
  sessionId: string,
  deviceId: string,
  providerId: string | null
): Promise<void> {
  if (!(await getSetting('artifacts.actions.enabled'))) return;

  try {
    const res = await fetch(
      `${deviceUrl(providerBaseFor(serial), serial)}/recording/stop`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }
    );
    if (!res.ok) return;

    const body = (await res.json()) as {
      result: { sizeBytes: number; eventCount: number } | null;
    };
    if (!body.result || body.result.eventCount === 0) return;

    await db.insert(sessionArtifacts).values({
      sessionId,
      deviceId,
      kind: 'actions',
      providerId: providerId ?? 'unknown',
      sizeBytes: body.result.sizeBytes,
      // The `lineCount` column carries the action count here — same "how much inside" sense.
      lineCount: body.result.eventCount,
    });
  } catch {
    // A missing log must not get in the way of returning the device.
  }
}

export interface ArtifactRow {
  id: string;
  kind: string;
  sizeBytes: number;
  lineCount: number | null;
  createdAt: Date;
  sessionId: string;
  serial: string;
  /** The device's custom name, or the model (or serial) when absent. Next to the serial. */
  deviceName: string;
  providerId: string;
  /** Who worked in the session the artifact comes from — for grouping and filtering. */
  userEmail: string;
  userName: string;
  /** Session start — a more sensible group header than the file's save time. */
  sessionStartedAt: Date;
}

/** A user's session artifacts; others' are invisible except to an admin. */
export async function listArtifacts(
  userId: string,
  includeAll: boolean
): Promise<ArtifactRow[]> {
  const rows = await db
    .select({
      id: sessionArtifacts.id,
      kind: sessionArtifacts.kind,
      sizeBytes: sessionArtifacts.sizeBytes,
      lineCount: sessionArtifacts.lineCount,
      createdAt: sessionArtifacts.createdAt,
      sessionId: sessionArtifacts.sessionId,
      serial: devices.serial,
      model: devices.model,
      metadata: devices.metadata,
      providerId: sessionArtifacts.providerId,
      ownerId: deviceSessions.userId,
      userEmail: users.email,
      userName: users.name,
      sessionStartedAt: deviceSessions.startedAt,
    })
    .from(sessionArtifacts)
    .innerJoin(deviceSessions, eq(deviceSessions.id, sessionArtifacts.sessionId))
    .innerJoin(devices, eq(devices.id, sessionArtifacts.deviceId))
    .innerJoin(users, eq(users.id, deviceSessions.userId));

  return rows
    .filter((r) => includeAll || r.ownerId === userId)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map(({ ownerId: _ownerId, model, metadata, ...rest }) => ({
      ...rest,
      deviceName:
        (metadata as { customName?: string } | null)?.customName?.trim() ||
        model ||
        rest.serial,
    }));
}

/** Checks whether the artifact belongs to the user — before downloading the file. */
export async function findArtifactForUser(
  artifactId: string,
  userId: string,
  includeAll: boolean
): Promise<ArtifactRow | null> {
  const all = await listArtifacts(userId, includeAll);
  return all.find((a) => a.id === artifactId) ?? null;
}

/**
 * Deletes entries older than the retention period and asks the provider to
 * remove the files. Without this the disk fills up, just more slowly.
 */
export async function pruneArtifacts(): Promise<number> {
  const days = (await getSetting('artifacts.retentionDays')) as number;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const removed = await db
    .delete(sessionArtifacts)
    .where(and(lt(sessionArtifacts.createdAt, cutoff)))
    .returning({ id: sessionArtifacts.id });

  try {
    await fetch(`${env.PROVIDER_API_URL}/artifacts/prune`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ days }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    // Entries are gone; a later run will clean up the files.
  }

  return removed.length;
}
