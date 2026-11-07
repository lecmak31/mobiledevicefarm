import { eq, and, isNull, inArray, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/client.js';
import { deviceAlerts, devices, devicePools, deviceSessions, users } from '../db/schema.js';
import { getAllSettings } from './settings.service.js';
import { buildInfo } from '../build-info.js';

/**
 * Farm health alerts.
 *
 * We'd been collecting device health for ages and nobody looked at it: battery,
 * temperature, and storage usage landed in the DB, while "which phone is
 * broken?" meant scanning the list by eye. At thirty units that doesn't scale
 * at all — the farm has to report for itself.
 *
 * In `details` we keep DATA, not a finished sentence: `message` is built once,
 * at detection, so "unresponsive for 18 min" stayed in the DB forever — an
 * hour later it lied, and being written in Polish it ignored the UI language.
 * The human-facing text is composed by the browser, with the time computed
 * live. The `message` column stays for logs and future notifications.
 *
 * The rules are deliberately dull and derivable from data we already have.
 * Each alert closes itself when its cause disappears: a drained phone plugged
 * into a charger shouldn't leave an entry to dismiss by hand. So the list of
 * open alerts always describes NOW, not history.
 */

export type AlertKind =
  | 'offline'
  | 'provider_down'
  | 'version_mismatch'
  | 'needs_authorization'
  | 'battery_low'
  | 'overheating'
  | 'session_stuck';

interface DetectedAlert {
  deviceId: string;
  kind: AlertKind;
  severity: 'warning' | 'critical';
  message: string;
  details: Record<string, unknown>;
}

export interface AlertsReport {
  opened: number;
  closed: number;
  open: number;
}

/**
 * Checks all rules and reconciles the alert state with reality.
 *
 * Returns the counts opened and closed in this run — for the log and tests.
 */
export async function evaluateDeviceAlerts(
  now: Date = new Date()
): Promise<AlertsReport> {
  const settingsCtx = await getAllSettings();
  // Off means nothing is detected — reconcile still runs, so alerts that were open
  // close instead of staying on the dashboard for ever.
  if (!settingsCtx['alerts.enabled']) return reconcile([], now);

  const progOffline = Number(settingsCtx['alerts.offlineMinutes']);
  const batteryThreshold = Number(settingsCtx['alerts.batteryPercent']);
  const tempThreshold = Number(settingsCtx['alerts.temperatureC']);
  const sessionThreshold = Number(settingsCtx['alerts.sessionHours']);

  const list = await db
    .select({
      id: devices.id,
      serial: devices.serial,
      model: devices.model,
      status: devices.status,
      providerId: devices.providerId,
      providerVersion: devices.providerVersion,
      lastHeartbeat: devices.lastHeartbeat,
      connectionState: devices.connectionState,
      batteryLevel: devices.batteryLevel,
      batteryPowered: devices.batteryPowered,
      batteryTemperature: devices.batteryTemperature,
    })
    .from(devices)
    // A retired phone (permanently unplugged) is offline by definition — it
    // shouldn't call for attention. Skipping it here also closes its existing
    // alerts: it never enters `detected`, so `reconcile` closes them.
    .where(isNull(devices.retiredAt));

  const detected: DetectedAlert[] = [];

  const silence = (d: { lastHeartbeat: Date | null }) =>
    d.lastHeartbeat
      ? (now.getTime() - d.lastHeartbeat.getTime()) / 60_000
      : Number.POSITIVE_INFINITY;

  /**
   * A whole provider went silent — that's one event, not thirty.
   *
   * A provider serves every phone on one machine, so its failure silences them
   * all within the same second. Emitting a separate alert for each would give
   * thirty identical lines in which a real single problem — a drained or
   * overheating phone — would drown.
   *
   * We group only from two phones up: with one, "provider not responding" and
   * "phone not responding" are practically the same sentence, and the latter
   * says more.
   */
  const byProvider = new Map<string, typeof list>();
  for (const d of list) {
    const key = d.providerId ?? '';
    if (!key) continue;
    byProvider.set(key, [...(byProvider.get(key) ?? []), d]);
  }

  const bulkReported = new Set<string>();

  /**
   * A provider runs a different version than the server.
   *
   * This is worse than an outright failure: both sides come up, talk, and work
   * "almost right", while the symptoms surface at random — after one update out
   * of two, with providers on several machines. We compare the version with the
   * commit, because two artifacts with the same number can carry different code.
   */
  const myVersion = `${buildInfo.version} (${buildInfo.commit})`;

  for (const [providerId, devices] of byProvider) {
    const reported = devices.find((d) => d.providerVersion)?.providerVersion;
    // No version means "provider predates this change, or hasn't checked in
    // yet" — that's not a mismatch, just missing information.
    if (!reported || reported === myVersion) continue;
    // Phones without a signal get their own alert; the version of a silent
    // provider isn't known for sure anyway.
    if (devices.every((d) => silence(d) > progOffline)) continue;

    detected.push({
      deviceId: devices[0].id,
      kind: 'version_mismatch',
      severity: 'warning',
      message: `Provider ${providerId} działa na ${reported}, serwer na ${myVersion}`,
      details: { providerId, providerVersion: reported, serverVersion: myVersion },
    });
  }

  for (const [providerId, devices] of byProvider) {
    if (devices.length < 2) continue;
    if (!devices.every((d) => silence(d) > progOffline)) continue;

    // The reference point is the MOST RECENT signal: the provider was alive as
    // long as even one of its phones was still checking in.
    const last = devices
      .map((d) => d.lastHeartbeat?.getTime() ?? 0)
      .reduce((a, b) => Math.max(a, b), 0);

    detected.push({
      deviceId: devices[0].id,
      kind: 'provider_down',
      severity: 'critical',
      message: `Provider ${providerId} nie odzywa się — ${devices.length} telefonów bez sygnału`,
      details: {
        providerId,
        deviceCount: devices.length,
        serials: devices.map((d) => d.serial),
        since: last > 0 ? new Date(last).toISOString() : null,
      },
    });

    for (const d of devices) bulkReported.add(d.id);
  }

  for (const d of list) {
    const name = d.model ? `${d.model} (${d.serial})` : d.serial;

    /**
     * A phone disappeared.
     *
     * We measure from the last signal, not the `status` column: status is set
     * by the very loop that may itself be what stopped working.
     */
    const noSignal = silence(d);

    if (noSignal > progOffline) {
      // A phone already covered by a provider alert doesn't get its own —
      // one cause, one line on the list.
      if (bulkReported.has(d.id)) continue;

      /**
       * A phone waiting for debugging authorization is not the same as a phone
       * with a yanked-out cable.
       *
       * The "Allow USB debugging?" dialog comes back after a system update, a
       * factory reset, and a host-key change — and until someone touches it the
       * phone just sits there. A "no signal" message then sent someone hunting
       * for a cable instead of looking at the device screen.
       */
      if (d.connectionState === 'unauthorized') {
        detected.push({
          deviceId: d.id,
          kind: 'needs_authorization',
          severity: 'warning',
          message: `${name} czeka na potwierdzenie debugowania na ekranie telefonu`,
          details: { serial: d.serial, since: d.lastHeartbeat?.toISOString() ?? null },
        });
        continue;
      }

      detected.push({
        deviceId: d.id,
        kind: 'offline',
        severity: 'critical',
        message: `${name} nie odzywa się od ${Number.isFinite(noSignal) ? Math.round(noSignal) : '∞'} min`,
        details: {
          serial: d.serial,
          // A reference point, not the result of a subtraction — otherwise the
          // number freezes at the moment of detection.
          since: d.lastHeartbeat ? d.lastHeartbeat.toISOString() : null,
        },
      });
      // A phone without connectivity has no trustworthy battery or temperature
      // readings — piling on alerts from stale data would only clutter the list.
      continue;
    }

    /**
     * Battery.
     *
     * A phone on a charger with a low level is a normal transient state, not a
     * problem — we warn only when nobody is charging it.
     */
    if (
      d.batteryLevel !== null &&
      d.batteryLevel < batteryThreshold &&
      d.batteryPowered === false
    ) {
      detected.push({
        deviceId: d.id,
        kind: 'battery_low',
        severity: d.batteryLevel < 10 ? 'critical' : 'warning',
        message: `${name}: bateria ${d.batteryLevel}% i nie ładuje się`,
        details: { serial: d.serial, batteryLevel: d.batteryLevel },
      });
    }

    if (d.batteryTemperature !== null && d.batteryTemperature > tempThreshold) {
      detected.push({
        deviceId: d.id,
        kind: 'overheating',
        severity: 'warning',
        message: `${name}: ${d.batteryTemperature.toFixed(1)}°C — powyżej progu ${tempThreshold}°C`,
        details: {
          serial: d.serial,
          temperature: d.batteryTemperature,
          threshold: tempThreshold,
        },
      });
    }
  }

  /**
   * A session held since morning.
   *
   * The idle timeout closes empty sessions, but someone clicking once an hour
   * will keep a phone to themselves all day — usually without realizing they're
   * still blocking it.
   */
  const long = await db
    .select({
      deviceId: deviceSessions.deviceId,
      startedAt: deviceSessions.startedAt,
      serial: devices.serial,
      model: devices.model,
      email: users.email,
    })
    .from(deviceSessions)
    .innerJoin(devices, eq(devices.id, deviceSessions.deviceId))
    .innerJoin(users, eq(users.id, deviceSessions.userId))
    .where(eq(deviceSessions.status, 'active'));

  for (const s of long) {
    const hours = (now.getTime() - s.startedAt.getTime()) / 3_600_000;
    if (hours < sessionThreshold) continue;

    const name = s.model ? `${s.model} (${s.serial})` : s.serial;
    detected.push({
      deviceId: s.deviceId,
      kind: 'session_stuck',
      severity: 'warning',
      message: `${name}: zajęte od ${Math.round(hours)} h przez ${s.email}`,
      details: {
        serial: s.serial,
        // The session start, not its length: the alert only opens past the
        // threshold, so its age isn't the same as the time in use.
        since: s.startedAt.toISOString(),
        user: s.email,
      },
    });
  }

  return reconcile(detected, now);
}

/**
 * Brings the DB in line with what's visible now: opens the missing ones, closes
 * the stale ones, leaves existing ones alone (so `openedAt` still says how long
 * the problem has lasted).
 */
async function reconcile(detected: DetectedAlert[], now: Date): Promise<AlertsReport> {
  const open = await db
    .select({
      id: deviceAlerts.id,
      deviceId: deviceAlerts.deviceId,
      kind: deviceAlerts.kind,
    })
    .from(deviceAlerts)
    .where(isNull(deviceAlerts.closedAt));

  const key = (deviceId: string, kind: string) => `${deviceId}:${kind}`;
  const currentKeys = new Set(detected.map((w) => key(w.deviceId, w.kind)));
  const already = new Set(open.map((a) => key(a.deviceId, a.kind)));

  const toOpen = detected.filter((w) => !already.has(key(w.deviceId, w.kind)));
  const toClose = open.filter((a) => !currentKeys.has(key(a.deviceId, a.kind)));

  if (toOpen.length > 0) {
    // `onConflictDoNothing` instead of a check in code: two parallel runs (e.g.
    // after a server restart) must not duplicate an alert.
    await db
      .insert(deviceAlerts)
      .values(
        toOpen.map((w) => ({
          deviceId: w.deviceId,
          kind: w.kind,
          severity: w.severity,
          message: w.message,
          details: w.details,
          openedAt: now,
        }))
      )
      .onConflictDoNothing();
  }

  if (toClose.length > 0) {
    await db
      .update(deviceAlerts)
      .set({ closedAt: now })
      .where(
        inArray(
          deviceAlerts.id,
          toClose.map((a) => a.id)
        )
      );
  }

  return {
    opened: toOpen.length,
    closed: toClose.length,
    open: currentKeys.size,
  };
}

/** Open alerts with device data — for the UI. */
/**
 * `visibility` is `listVisibilityCondition(viewer)`: an alert names the serial and
 * model, so it must not show a phone the device list would hide.
 */
export async function listOpenAlerts(visibility: SQL = sql`true`) {
  return db
    .select({
      id: deviceAlerts.id,
      kind: deviceAlerts.kind,
      severity: deviceAlerts.severity,
      message: deviceAlerts.message,
      details: deviceAlerts.details,
      openedAt: deviceAlerts.openedAt,
      serial: devices.serial,
      model: devices.model,
    })
    .from(deviceAlerts)
    .innerJoin(devices, eq(devices.id, deviceAlerts.deviceId))
    .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
    // Retired phones drop off "needs attention" immediately, not only after
    // the next evaluation run.
    .where(and(isNull(deviceAlerts.closedAt), isNull(devices.retiredAt), visibility))
    .orderBy(deviceAlerts.openedAt);
}

export const __testing = { reconcile };
export type { DetectedAlert };
