import { Redis } from 'ioredis';
import { eq, inArray } from 'drizzle-orm';
import pino from 'pino';
import { db } from '../db/client.js';
import { writeAuditLog } from '../services/audit.service.js';
import { touchSessionActivity } from '../services/session-timeout.service.js';
import { devices, devicePools, users } from '../db/schema.js';
import { canSeeDevice, isAdminRole } from '../services/device-access.js';
import { env } from '../config/env.js';
import { getRedis } from './redis.js';
import { devicesOnline } from '../telemetry/metrics.js';

const logger = pino({ level: 'info' });

interface DeviceStateMessage {
  serial: string;
  status: string;
  providerId: string;
  /** Platform from the provider; absent = 'android' (backward compatibility). */
  platform?: 'android' | 'ios';
  /** HTTP API address of the provider holding this device (command routing). */
  apiBaseUrl?: string;
  streamUrl: string;
  /** Audio stream URL (WS, iOS phone audio). Absent = no audio. */
  audioStreamUrl?: string;
  /** Fast H.264 preview (WS, iOS). Absent = the capture isn't running → MJPEG. */
  videoStreamUrl?: string;
  properties: {
    model: string | null;
    manufacturer: string | null;
    marketName: string | null;
    sdkVersion: string | null;
    osVersion: string | null;
    abi: string | null;
    displayWidth: number | null;
    displayHeight: number | null;
    formFactor: 'tablet' | 'phone' | null;
  } | null;
  timestamp: number;
}

/**
 * Device state snapshot the provider keeps in Redis.
 *
 * The provider writes it on every state change and refreshes its expiry on
 * each heartbeat, so as long as the device is alive Redis holds a current
 * description. For the server it's the only way to learn anything about a state
 * whose announcement it missed.
 */
export interface SnapshotSource {
  listKeys(): Promise<string[]>;
  read(key: string): Promise<string | null>;
}

const SNAPSHOT_PREFIX = 'mdf:device:';
const SNAPSHOT_FIELD = 'state';

/** Snapshots from Redis; SCAN instead of KEYS, to avoid blocking the DB on a large farm. */
export function redisSnapshots(): SnapshotSource {
  return {
    async listKeys() {
      const redis = getRedis();
      const found: string[] = [];
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(
          cursor,
          'MATCH',
          `${SNAPSHOT_PREFIX}*`,
          'COUNT',
          100
        );
        cursor = next;
        found.push(...keys);
      } while (cursor !== '0');
      return found;
    },
    read: (key) => getRedis().hget(key, SNAPSHOT_FIELD),
  };
}

/**
 * Timestamp of the last applied state, per device.
 *
 * Snapshot reconciliation runs in parallel with the subscriber, so without
 * this a second-old snapshot could overwrite a fresher message that just
 * arrived on the channel.
 */
const lastAppliedAt = new Map<string, number>();

// SSE clients listening for device status changes. Each one remembers who is
// on the other end, so an event reaches only the people who may see that phone.
export interface SSEClient {
  userId: string;
  send: (data: string) => void;
  close: () => void;
}

const sseClients = new Set<SSEClient>();

export function addSSEClient(client: SSEClient): void {
  sseClients.add(client);
}

export function removeSSEClient(client: SSEClient): void {
  sseClients.delete(client);
}

/** For tests: how many streams are open. */
export function sseClientCount(): number {
  return sseClients.size;
}

/**
 * Sends a device event to the streams of people who can see that device.
 *
 * The same rule as the device list (canSeeDevice): another team's phone or one
 * in quarantine must not leak through the stream either. Role and team are read
 * from the database on every event, not taken from the token - a person moved
 * to another team stops seeing the old team's phones right away, and the stream
 * of a deactivated or deleted account is closed.
 */
export async function broadcastDeviceEvent(event: string, serial: string, data: unknown): Promise<void> {
  if (sseClients.size === 0) return;
  const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

  const [device] = await db
    .select({ poolId: devices.poolId, poolTeamId: devicePools.teamId })
    .from(devices)
    .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
    .where(eq(devices.serial, serial))
    .limit(1);

  const clients = [...sseClients];
  const userIds = [...new Set(clients.map((c) => c.userId))];
  const people = await db
    .select({ id: users.id, role: users.role, teamId: users.teamId, isActive: users.isActive, deletedAt: users.deletedAt })
    .from(users)
    .where(inArray(users.id, userIds));
  const byId = new Map(people.map((p) => [p.id, p]));

  for (const client of clients) {
    const person = byId.get(client.userId);
    if (!person || !person.isActive || person.deletedAt) {
      sseClients.delete(client);
      try { client.close(); } catch { /* already gone */ }
      continue;
    }
    // A device not in the database yet is visible to admins only.
    const visible = device
      ? canSeeDevice(person, { poolId: device.poolId, poolTeamId: device.poolTeamId })
      : isAdminRole(person.role);
    if (!visible) continue;
    try {
      client.send(message);
    } catch {
      sseClients.delete(client);
    }
  }
}

/**
 * Reconciles device state from snapshots in Redis.
 *
 * State announcements go over pub/sub, which has no replay: a message sent
 * while the server isn't listening is lost for good. A single server restart
 * was enough to leave every phone in the DB as offline until the providers
 * restarted — heartbeats only refreshed the timestamp, and only a state
 * announcement can change the status.
 */
export async function reconcileFromSnapshots(
  source: SnapshotSource
): Promise<number> {
  let applied = 0;

  for (const key of await source.listKeys()) {
    try {
      const raw = await source.read(key);
      if (!raw) continue;
      await handleDeviceState(JSON.parse(raw) as DeviceStateMessage);
      applied++;
    } catch (err) {
      // One malformed snapshot must not block the rest.
      logger.error({ err, key }, 'Failed to reconcile state from snapshot');
    }
  }

  if (applied > 0) logger.info({ applied }, 'Reconciled device state from Redis');
  return applied;
}

/**
 * Start subscribing to Redis device state messages.
 * Updates PostgreSQL and broadcasts SSE to connected browsers.
 */
export async function startDeviceSubscriber(): Promise<() => void> {
  const sub = new Redis(env.REDIS_URL);
  const snapshots = redisSnapshots();

  await sub.subscribe('mdf:device:state', 'mdf:device:heartbeat', 'mdf:device:transition');

  sub.on('message', async (channel, message) => {
    try {
      if (channel === 'mdf:device:state') {
        const state: DeviceStateMessage = JSON.parse(message);
        await handleDeviceState(state);
      } else if (channel === 'mdf:device:heartbeat') {
        const heartbeat = JSON.parse(message);
        await handleHeartbeat(heartbeat, snapshots);
      } else if (channel === 'mdf:device:transition') {
        await handleTransition(JSON.parse(message));
      }
    } catch (err) {
      logger.error({ err, channel }, 'Error processing device message');
    }
  });

  // Only after subscribing: there must be no gap between reading the snapshots
  // and listening in which an announcement is lost again. The reverse order
  // would risk the same bug, just in a shorter window.
  await reconcileFromSnapshots(snapshots).catch((err) =>
    logger.error({ err }, 'Reconciling state from Redis failed')
  );

  logger.info('Device state subscriber started');

  return () => {
    sub.unsubscribe();
    sub.disconnect();
  };
}

/**
 * Provider HTTP API address per device — for routing commands to the right
 * machine (e.g. an iPhone sits on a Mac provider, not the default
 * PROVIDER_API_URL). The provider supplies it in the state; no entry = global
 * env.PROVIDER_API_URL, so a single-machine setup (one provider) works as before.
 */
const providerBaseBySerial = new Map<string, string>();

export function providerBaseFor(serial: string): string {
  return providerBaseBySerial.get(serial) ?? env.PROVIDER_API_URL;
}

/**
 * Audio stream URL per device — like `providerBaseBySerial`, in memory (not the
 * DB), because it depends on the provider topology (host/port/TLS) that the
 * provider supplies in the state. Returned from the ticket route; no entry =
 * device without audio.
 */
const audioUrlBySerial = new Map<string, string>();

export function audioStreamUrlFor(serial: string): string | null {
  return audioUrlBySerial.get(serial) ?? null;
}

/** iOS fast-preview URL, like the audio one; absent while the provider has no capture. */
const videoUrlBySerial = new Map<string, string>();

export function videoStreamUrlFor(serial: string): string | null {
  return videoUrlBySerial.get(serial) ?? null;
}

export async function handleDeviceState(state: DeviceStateMessage): Promise<void> {
  const previous = lastAppliedAt.get(state.serial);
  if (previous !== undefined && state.timestamp < previous) return;
  lastAppliedAt.set(state.serial, state.timestamp);

  if (state.apiBaseUrl) providerBaseBySerial.set(state.serial, state.apiBaseUrl);
  if (state.audioStreamUrl) audioUrlBySerial.set(state.serial, state.audioStreamUrl);
  else audioUrlBySerial.delete(state.serial); // audio off → don't leave a stale URL behind
  if (state.videoStreamUrl) videoUrlBySerial.set(state.serial, state.videoStreamUrl);
  else videoUrlBySerial.delete(state.serial);

  const now = new Date();

  // Upsert device in database
  const existing = await db
    .select({ id: devices.id, status: devices.status })
    .from(devices)
    .where(eq(devices.serial, state.serial))
    .limit(1);

  // The provider knows nothing about sessions — to it, a connected phone is
  // simply "online". If that overwrote `busy`, the device would reappear in the
  // free list during someone's session. The opposite direction we let through:
  // a phone that really vanished should vanish from the list too.
  const applied =
    existing[0]?.status === 'busy' && state.status === 'online'
      ? 'busy'
      : state.status;

  if (existing.length > 0) {
    // We overwrite hardware data ONLY with what the provider actually read.
    // `getprop` on a busy phone can briefly return null, and such a heartbeat
    // used to wipe good values to null — hence the disappearing model, OS and
    // SDK in the list. We don't write a missing value, exactly as with
    // `formFactor` (model/OS/SDK don't change in a phone, so losing them > no change).
    const p = state.properties;
    // Update
    await db
      .update(devices)
      .set({
        status: applied,
        providerId: state.providerId,
        streamUrl: state.streamUrl,
        ...(state.platform ? { platform: state.platform } : {}),
        ...(p?.model != null ? { model: p.model } : {}),
        ...(p?.manufacturer != null ? { manufacturer: p.manufacturer } : {}),
        ...(p?.marketName != null ? { marketName: p.marketName } : {}),
        ...(p?.sdkVersion != null ? { sdkVersion: p.sdkVersion } : {}),
        ...(p?.osVersion != null ? { osVersion: p.osVersion } : {}),
        ...(p?.abi != null ? { abi: p.abi } : {}),
        ...(p?.displayWidth != null ? { displayWidth: p.displayWidth } : {}),
        ...(p?.displayHeight != null ? { displayHeight: p.displayHeight } : {}),
        ...(p?.formFactor ? { formFactor: p.formFactor } : {}),
        lastHeartbeat: now,
        updatedAt: now,
        // A retired phone that's back on the bus (online) revives on its own —
        // retirement is "hide while it's gone", not "delete forever". We clear
        // it only on online, so a momentary "offline" doesn't un-retire it.
        ...(state.status === 'online' ? { retiredAt: null } : {}),
      })
      .where(eq(devices.serial, state.serial));
  } else {
    // Insert new device
    await db.insert(devices).values({
      serial: state.serial,
      platform: state.platform ?? 'android',
      status: applied,
      providerId: state.providerId,
      streamUrl: state.streamUrl,
      model: state.properties?.model,
      manufacturer: state.properties?.manufacturer,
      marketName: state.properties?.marketName,
      sdkVersion: state.properties?.sdkVersion,
      osVersion: state.properties?.osVersion,
      abi: state.properties?.abi,
      displayWidth: state.properties?.displayWidth,
      displayHeight: state.properties?.displayHeight,
      formFactor: state.properties?.formFactor ?? null,
      lastHeartbeat: now,
      createdAt: now,
      updatedAt: now,
    });
  }

  // Update Prometheus gauge
  const onlineDevices = await db
    .select({ id: devices.id })
    .from(devices)
    .where(eq(devices.status, 'online'));
  devicesOnline.set(onlineDevices.length);

  // Broadcast to the SSE streams of people who can see this device
  await broadcastDeviceEvent('deviceStatus', state.serial, {
    serial: state.serial,
    status: applied,
    model: state.properties?.model,
    streamUrl: state.streamUrl,
  }).catch((err) => logger.warn({ err, serial: state.serial }, 'SSE broadcast failed'));

  logger.info(
    { serial: state.serial, status: applied },
    'Device state updated in DB'
  );
}

/** Device health summary, attached by the provider to the heartbeat. */
interface HealthSummary {
  batteryLevel?: number | null;
  batteryPowered?: boolean | null;
  batteryTemperature?: number | null;
  storageUsedPercent?: number | null;
  /** SIM cards; `undefined` means "the provider didn't manage to read them". */
  sim?: {
    slots: Array<{
      slot: number;
      present: boolean;
      state: string;
      operator: string | null;
      type: 'physical' | 'esim' | 'unknown';
    }>;
    hasCard: boolean;
  } | null;
}

/**
 * A heartbeat is proof the device is alive — a timestamp alone isn't enough.
 *
 * When a beat arrives from a device the DB lists as offline, it means a state
 * announcement was lost somewhere. We then reach for the snapshot, because a
 * heartbeat carries neither the stream URL nor the phone's properties —
 * flipping just the status would leave an entry with a stale `streamUrl`, i.e.
 * a preview that doesn't work.
 */
/**
 * A change in the phone's connection state.
 *
 * We write it to the usage log, not a separate table: it's an event of exactly
 * the same nature as the rest ("what happened to this device and when"), and
 * the log already has filtering, pagination and a place in the UI. A separate
 * table would mean a second screen to build and a second retention to mind.
 *
 * The entry is systemic — no user, because nobody triggered it.
 */
type TransitionEvent = {
  serial: string;
  from: string | null;
  to: string;
  attempt?: number;
  providerId?: string;
};

// Per-serial queue: a reboot publishes `offline` and `removed` in the same ms, and
// the message handler doesn't await, so concurrent writes let `offline` win.
const transitionQueues = new Map<string, Promise<void>>();

export function handleTransition(event: TransitionEvent): Promise<void> {
  const previous = transitionQueues.get(event.serial) ?? Promise.resolve();
  // A failed predecessor must not stall the queue; its caller already got the error.
  const run = () => applyTransition(event);
  const current = previous.then(run, run);
  transitionQueues.set(event.serial, current);
  const forget = () => {
    if (transitionQueues.get(event.serial) === current) transitionQueues.delete(event.serial);
  };
  current.then(forget, forget);
  return current;
}

async function applyTransition(event: TransitionEvent): Promise<void> {
  // We store the state on the device, because alerts have to read it on every
  // run — digging through the log every minute would be wasteful.
  await db
    .update(devices)
    .set({ connectionState: event.to })
    .where(eq(devices.serial, event.serial))
    .catch(() => undefined);

  await writeAuditLog({
    action: 'device.connection',
    resourceType: 'device',
    resourceId: event.serial,
    details: {
      from: event.from,
      to: event.to,
      ...(event.attempt ? { attempt: event.attempt } : {}),
      ...(event.providerId ? { providerId: event.providerId } : {}),
    },
  }).catch((err) => logger.error({ err }, 'Failed to record connection change'));
}

export async function handleHeartbeat(
  heartbeat: {
    serial: string;
    timestamp: number;
    /** Provider noticed a tap in the preview or traffic on the ADB bridge. */
    activity?: boolean;
    /** Provider version — to detect skew against the server version. */
    version?: string;
    commit?: string;
    health?: HealthSummary | null;
  },
  snapshots?: SnapshotSource
): Promise<void> {
  const now = new Date();

  // Health arrives less often than the heartbeat (the provider reads it every
  // ~60s) and can be absent right after start. Missing data leaves the previous
  // values rather than zeroing the columns on every beat.
  const health = heartbeat.health
    ? {
        batteryLevel: heartbeat.health.batteryLevel,
        batteryPowered: heartbeat.health.batteryPowered,
        batteryTemperature: heartbeat.health.batteryTemperature,
        storageUsedPercent: heartbeat.health.storageUsedPercent,
        // A missing card read leaves the previous value: a phone briefly
        // unpolled shouldn't pretend its cards were removed.
        ...(heartbeat.health.sim !== undefined ? { sim: heartbeat.health.sim } : {}),
        healthUpdatedAt: now,
      }
    : {};

  const [updated] = await db
    .update(devices)
    .set({
      lastHeartbeat: now,
      // We store "version (commit)", because the number alone can't tell apart
      // two artifacts built from the same version but different code.
      ...(heartbeat.version
        ? { providerVersion: `${heartbeat.version} (${heartbeat.commit ?? '?'})` }
        : {}),
      ...health,
    })
    .where(eq(devices.serial, heartbeat.serial))
    .returning({ id: devices.id, status: devices.status });

  /**
   * Work in the preview alone, or in the console over `adb`, leaves no request
   * on the server — without this signal the idle timeout would take the phone
   * away from someone who is actively using it.
   */
  if (heartbeat.activity && updated) {
    await touchSessionActivity(updated.id, now);
  }

  // Only offline or no row. Status `busy` isn't "online" either, but it means a
  // device in someone's hands — restoring the snapshot every five seconds would
  // take it away from the user mid-work.
  if (snapshots && (!updated || updated.status === 'offline')) {
    await restoreFromSnapshot(heartbeat.serial, snapshots);
  }
}

async function restoreFromSnapshot(
  serial: string,
  snapshots: SnapshotSource
): Promise<void> {
  try {
    const raw = await snapshots.read(`${SNAPSHOT_PREFIX}${serial}`);
    if (!raw) return;
    await handleDeviceState(JSON.parse(raw) as DeviceStateMessage);
    logger.info({ serial }, 'Restored device state after a lost announcement');
  } catch (err) {
    // The next heartbeat will try again in five seconds.
    logger.error({ err, serial }, 'Failed to restore state from snapshot');
  }
}
