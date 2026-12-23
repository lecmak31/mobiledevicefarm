import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, closeDatabase } from '../src/db/client.js';
import { devices } from '../src/db/schema.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import {
  handleDeviceState,
  handleHeartbeat,
  reconcileFromSnapshots,
  type SnapshotSource,
} from '../src/messaging/device-subscriber.js';

/**
 * Recovering device state after a lost announcement.
 *
 * Announcements go over pub/sub, which has no replay: a message sent while the
 * server isn't listening is lost. A server restart alone left phones in the DB
 * as offline until the providers restarted.
 *
 * Redis is mocked here — we check the server's decisions (what to restore, what
 * not to overwrite), not Redis itself.
 */
describe('Device state recovery', () => {
  const SERIAL = 'TEST123';

  function snapshot(overrides: Record<string, unknown> = {}) {
    return JSON.stringify({
      serial: SERIAL,
      status: 'online',
      providerId: 'provider-1',
      streamUrl: 'ws://127.0.0.1:28004',
      properties: {
        model: 'Pixel 7',
        manufacturer: 'Google',
        marketName: null,
        sdkVersion: '34',
        osVersion: '14',
        abi: 'arm64-v8a',
        displayWidth: 1080,
        displayHeight: 2400,
      },
      timestamp: Date.now(),
      ...overrides,
    });
  }

  /** Redis mock: just what the server reads from it, plus a read counter. */
  function fakeSnapshots(entries: Record<string, string>) {
    const reads: string[] = [];
    const source: SnapshotSource = {
      listKeys: async () => Object.keys(entries),
      read: async (key) => {
        reads.push(key);
        return entries[key] ?? null;
      },
    };
    return Object.assign(source, { reads });
  }

  const statusOf = async () => {
    const [row] = await db.select().from(devices).where(eq(devices.serial, SERIAL));
    return row;
  };

  async function insertDevice(status: string, streamUrl = 'ws://127.0.0.1:8400') {
    await db.insert(devices).values({
      poolId: await commonPoolId(),
      poolId: await commonPoolId(),
      serial: SERIAL,
      platform: 'android',
      status,
      streamUrl,
      lastHeartbeat: new Date(),
    });
  }

  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it('restores a device from the snapshot on startup', async () => {
    await insertDevice('offline');

    const applied = await reconcileFromSnapshots(
      fakeSnapshots({ [`mdf:device:${SERIAL}`]: snapshot() })
    );

    expect(applied).toBe(1);
    const row = await statusOf();
    expect(row.status).toBe('online');
    // Not just the status: the stream URL may have changed with the provider
    // restart, and a stale one gives a stream view that doesn't work.
    expect(row.streamUrl).toBe('ws://127.0.0.1:28004');
  });

  it('creates a device the server has never seen', async () => {
    const applied = await reconcileFromSnapshots(
      fakeSnapshots({ [`mdf:device:${SERIAL}`]: snapshot() })
    );

    expect(applied).toBe(1);
    expect((await statusOf()).model).toBe('Pixel 7');
  });

  it('one invalid snapshot does not block the others', async () => {
    const applied = await reconcileFromSnapshots(
      fakeSnapshots({
        'mdf:device:ZEPSUTA': '{to nie jest json',
        [`mdf:device:${SERIAL}`]: snapshot(),
      })
    );

    expect(applied).toBe(1);
    expect((await statusOf()).status).toBe('online');
  });

  it('heartbeat restores a device marked offline', async () => {
    // The reaper marks missing heartbeats as offline; when they return and the
    // state announcement was lost, nothing else would bring the device back up.
    await insertDevice('offline');

    await handleHeartbeat(
      { serial: SERIAL, timestamp: Date.now() },
      fakeSnapshots({ [`mdf:device:${SERIAL}`]: snapshot() })
    );

    const row = await statusOf();
    expect(row.status).toBe('online');
    expect(row.streamUrl).toBe('ws://127.0.0.1:28004');
  });

  it("heartbeat does not touch a device in someone's session", async () => {
    // The provider knows nothing of sessions and has "online" in its snapshot.
    // Restoring it on every heartbeat would take a busy phone every five seconds.
    await insertDevice('busy');
    const snapshots = fakeSnapshots({ [`mdf:device:${SERIAL}`]: snapshot() });

    await handleHeartbeat({ serial: SERIAL, timestamp: Date.now() }, snapshots);

    expect((await statusOf()).status).toBe('busy');
    // And without touching the snapshot: heartbeats arrive every five seconds
    // from every device, so a "just in case" read is a constant cost for nothing.
    expect(snapshots.reads).toEqual([]);
  });

  it('an "online" announcement does not free a busy device', async () => {
    await insertDevice('busy');

    await handleDeviceState(JSON.parse(snapshot()));

    const row = await statusOf();
    expect(row.status).toBe('busy');
    // The rest of the description should still update despite the kept status.
    expect(row.streamUrl).toBe('ws://127.0.0.1:28004');
  });

  it('an "offline" announcement takes a busy device off the list', async () => {
    // A phone that really is gone should disappear — otherwise it would stay on
    // the list as busy with nobody on it.
    await insertDevice('busy');

    await handleDeviceState(JSON.parse(snapshot({ status: 'offline' })));

    expect((await statusOf()).status).toBe('offline');
  });

  it('an older snapshot does not overwrite a fresher announcement', async () => {
    // Recovery runs in parallel with the listener, so the order can be the
    // reverse of when the messages were created.
    const nowTs = Date.now();
    await handleDeviceState(
      JSON.parse(snapshot({ status: 'offline', timestamp: nowTs }))
    );
    await handleDeviceState(
      JSON.parse(snapshot({ status: 'online', timestamp: nowTs - 60_000 }))
    );

    expect((await statusOf()).status).toBe('offline');
  });

  it('does nothing when Redis has no snapshots', async () => {
    expect(await reconcileFromSnapshots(fakeSnapshots({}))).toBe(0);
  });

  it('an empty heartbeat does not erase the already read model, OS and SDK', async () => {
    // getprop on a busy phone can be momentarily empty. Such a heartbeat must
    // not erase what's already known — otherwise model, OS and SDK vanish from
    // the list.
    await handleDeviceState(JSON.parse(snapshot()));
    await handleDeviceState(
      JSON.parse(
        snapshot({
          properties: {
            model: null,
            manufacturer: null,
            marketName: null,
            sdkVersion: null,
            osVersion: null,
            abi: null,
            displayWidth: null,
            displayHeight: null,
          },
        })
      )
    );

    const row = await statusOf();
    expect(row.model).toBe('Pixel 7');
    expect(row.osVersion).toBe('14');
    expect(row.sdkVersion).toBe('34');
  });
});
