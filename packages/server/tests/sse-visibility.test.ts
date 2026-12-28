import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { devices, devicePools, teams, users } from '../src/db/schema.js';
import {
  addSSEClient,
  broadcastDeviceEvent,
  removeSSEClient,
  sseClientCount,
  type SSEClient,
} from '../src/messaging/device-subscriber.js';

const PASSWORD = 'securePassword123';

/**
 * The SSE device stream follows the same visibility rule as the device list:
 * a phone of another team, or one in quarantine, must not leak through it.
 */
describe('SSE device stream visibility', () => {
  let teamA: string;
  let teamB: string;
  const ids: Record<string, string> = {};
  let open: SSEClient[] = [];

  function stream(name: string) {
    const got: string[] = [];
    let closed = false;
    const client: SSEClient = {
      userId: ids[name],
      send: (data) => {
        got.push(/"serial":"([^"]+)"/.exec(data)?.[1] ?? data);
      },
      close: () => {
        closed = true;
      },
    };
    addSSEClient(client);
    open.push(client);
    return { got, isClosed: () => closed };
  }

  async function everyDeviceChanges() {
    for (const serial of ['SHARED', 'TEAM-A', 'TEAM-B', 'QUARANTINE', 'NOT-IN-DB']) {
      await broadcastDeviceEvent('deviceStatus', serial, { serial, status: 'online' });
    }
  }

  beforeEach(async () => {
    for (const c of open) removeSSEClient(c);
    open = [];
    await resetDatabase();
    [{ id: teamA }] = await db.insert(teams).values({ name: 'A' }).returning({ id: teams.id });
    [{ id: teamB }] = await db.insert(teams).values({ name: 'B' }).returning({ id: teams.id });
    const [poolA] = await db.insert(devicePools).values({ name: 'Pool A', teamId: teamA }).returning();
    const [poolB] = await db.insert(devicePools).values({ name: 'Pool B', teamId: teamB }).returning();
    await db.insert(devices).values([
      { serial: 'SHARED', platform: 'android', model: 'M', status: 'online', poolId: await commonPoolId() },
      { serial: 'TEAM-A', platform: 'android', model: 'M', status: 'online', poolId: poolA.id },
      { serial: 'TEAM-B', platform: 'android', model: 'M', status: 'online', poolId: poolB.id },
      { serial: 'QUARANTINE', platform: 'android', model: 'M', status: 'online' },
    ]);
    for (const [name, opts] of Object.entries({
      admin: { role: 'admin' as const },
      testerA: { teamId: teamA },
      testerB: { teamId: teamB },
      noTeam: {},
    })) {
      const u = await createUser({ email: `${name}@example.com`, name, password: PASSWORD }, opts);
      ids[name] = u.id;
    }
  });

  it('each stream gets only the phones its owner can see', async () => {
    const admin = stream('admin');
    const a = stream('testerA');
    const b = stream('testerB');
    const none = stream('noTeam');
    await everyDeviceChanges();

    expect(admin.got).toEqual(['SHARED', 'TEAM-A', 'TEAM-B', 'QUARANTINE', 'NOT-IN-DB']);
    expect(a.got).toEqual(['SHARED', 'TEAM-A']);
    expect(b.got).toEqual(['SHARED', 'TEAM-B']);
    expect(none.got).toEqual(['SHARED']);
  });

  it('a move to another team applies to an open stream right away', async () => {
    const a = stream('testerA');
    await db.update(users).set({ teamId: teamB }).where(eq(users.id, ids.testerA));
    await everyDeviceChanges();
    expect(a.got).toEqual(['SHARED', 'TEAM-B']);
  });

  it('the stream of a deactivated account is closed instead of fed', async () => {
    const a = stream('testerA');
    await db.update(users).set({ isActive: false }).where(eq(users.id, ids.testerA));
    const before = sseClientCount();
    await everyDeviceChanges();
    expect(a.got).toEqual([]);
    expect(a.isClosed()).toBe(true);
    expect(sseClientCount()).toBe(before - 1);
  });
});
