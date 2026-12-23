import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { handleTransition } from '../src/messaging/device-subscriber.js';
import { db } from '../src/db/client.js';
import { devices } from '../src/db/schema.js';
import { eq } from 'drizzle-orm';

/**
 * Measuring the symptoms of connection problems.
 *
 * USB failures all looked the same regardless of cause: the phone was simply
 * "offline". Without telling them apart you can't answer the question every
 * next decision hinges on — whether a hung transport dominates (fixable with a
 * command from the host) or the device dropped off the bus (which means walking
 * to the cabinet and reseating the cable).
 */
describe('Connection problem symptoms', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    await createUser(
      { email: 'admin@example.com', name: 'Admin', password: 'securePassword123' },
      { role: 'admin' }
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'admin@example.com', password: 'securePassword123' },
    });
    token = JSON.parse(res.body).accessToken;
  });

  const summary = async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/audit/connection-summary?days=7',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    return JSON.parse(res.body);
  };

  /**
   * The connection state is kept on the device, not just in the audit log.
   *
   * Alerts need to know whether a silent phone is waiting for a tap on the
   * debugging dialog or lost its cable — and digging through the log on every
   * run would be wasteful.
   */
  it('stores the latest state on the device', async () => {
    await db.insert(devices).values({
      serial: 'SER-STAN',
      model: 'Test',
      manufacturer: 'Test',
      androidVersion: '14',
      status: 'available',
      poolId: await commonPoolId(),
    });

    await handleTransition({ serial: 'SER-STAN', from: 'device', to: 'unauthorized' });

    const [after] = await db.select().from(devices).where(eq(devices.serial, 'SER-STAN'));
    expect(after.connectionState).toBe('unauthorized');

    await handleTransition({ serial: 'SER-STAN', from: 'unauthorized', to: 'device' });

    const [returned] = await db.select().from(devices).where(eq(devices.serial, 'SER-STAN'));
    expect(returned.connectionState).toBe('device');
  });

  /**
   * A reboot makes the provider publish `device → offline` and `offline → removed`
   * in the same millisecond. The subscriber doesn't await one message before the
   * next, so the last one published must still be the one that sticks.
   */
  it('with transitions at the same instant the last published state wins', async () => {
    await db.insert(devices).values({
      serial: 'SER-REBOOT',
      model: 'Test',
      manufacturer: 'Test',
      androidVersion: '14',
      status: 'available',
      poolId: await commonPoolId(),
    });

    for (let round = 0; round < 20; round++) {
      const last = round % 2 === 0 ? 'removed' : 'device';
      await Promise.all([
        handleTransition({ serial: 'SER-REBOOT', from: 'device', to: 'offline' }),
        handleTransition({ serial: 'SER-REBOOT', from: 'offline', to: last }),
      ]);
      const [row] = await db.select().from(devices).where(eq(devices.serial, 'SER-REBOOT'));
      expect(row.connectionState, `round ${round}`).toBe(last);
    }
  });

  it('distinguishes disappearing from the bus from a stalled transport', async () => {
    await handleTransition({ serial: 'SER1', from: 'device', to: 'removed' });
    await handleTransition({ serial: 'SER1', from: 'device', to: 'removed' });
    await handleTransition({ serial: 'SER2', from: 'device', to: 'offline' });

    const d = await summary();

    expect(d.total).toBe(3);
    expect(d.transitions['device → removed']).toBe(2);
    expect(d.transitions['device → offline']).toBe(1);
  });

  it('points to the phone causing the most trouble', async () => {
    // A single phone with a bad cable can generate most of the events — then
    // the answer is replacing the cable, not writing software.
    for (let i = 0; i < 5; i++) {
      await handleTransition({ serial: 'ZLY-KABEL', from: 'device', to: 'removed' });
    }
    await handleTransition({ serial: 'SER2', from: 'device', to: 'offline' });

    const d = await summary();

    expect(Object.keys(d.byDevice)[0]).toBe('ZLY-KABEL');
    expect(d.byDevice['ZLY-KABEL']).toBe(5);
  });

  it('records the result of a recovery attempt', async () => {
    // Without this we can't tell whether `reconnect` does anything — and it's
    // the only way to decide whether it's worth going further.
    await handleTransition({ serial: 'SER1', from: 'offline', to: 'reconnect-sent', attempt: 1 });
    await handleTransition({ serial: 'SER1', from: 'offline', to: 'device' });

    const d = await summary();

    expect(d.transitions['offline → reconnect-sent']).toBe(1);
    expect(d.transitions['offline → device'], 'brak śladu, że telefon wrócił').toBe(1);
  });

  it('events are system-level, not attributed to a person', async () => {
    // Nobody triggered this; attributing it to anyone would be a lie in a log
    // used to account for usage.
    await handleTransition({ serial: 'SER1', from: 'device', to: 'removed' });

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/audit?action=device.connection',
      headers: { authorization: `Bearer ${token}` },
    });
    const entry = JSON.parse(res.body).entries[0];

    expect(entry.userEmail).toBeNull();
    expect(entry.details).toMatchObject({ from: 'device', to: 'removed' });
  });
});
