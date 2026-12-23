import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq, isNull } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { devices, deviceAlerts, deviceSessions, appSettings, devicePools, teams } from '../src/db/schema.js';
import { evaluateDeviceAlerts, listOpenAlerts } from '../src/services/device-alerts.service.js';
import { setSetting } from '../src/services/settings.service.js';

/**
 * Farm health alerts.
 *
 * We collected phone health for ages and nobody looked at it. With thirty
 * units, "which one is broken?" has to surface itself. Key properties: an
 * alert doesn't duplicate on every run and clears once its cause is gone —
 * otherwise the list teaches people to ignore alerts.
 */
describe('Farm health alerts', () => {
  let app: FastifyInstance;
  let userId: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    const user = await createUser({
      email: 'qa@example.com',
      name: 'QA',
      password: 'securePassword123',
    });
    userId = user.id;
  });

  /** Phone with a given health; healthy and freshly seen by default. */
  async function makeDevice(overrides: Partial<typeof devices.$inferInsert> = {}) {
    const [d] = await db
      .insert(devices)
      .values({
        poolId: await commonPoolId(),
        serial: `SER-${Math.random().toString(36).slice(2, 8)}`,
        platform: 'android',
        model: 'Galaxy A34',
        status: 'online',
        streamUrl: 'ws://localhost:7400',
        providerId: 'provider-1',
        lastHeartbeat: new Date(),
        batteryLevel: 80,
        batteryPowered: true,
        batteryTemperature: 30,
        ...overrides,
      })
      .returning();
    return d;
  }

  const open = () =>
    db.select().from(deviceAlerts).where(isNull(deviceAlerts.closedAt));

  it('reports a phone that stopped responding', async () => {
    await makeDevice({ lastHeartbeat: new Date(Date.now() - 30 * 60_000) });

    const report = await evaluateDeviceAlerts();

    expect(report.opened).toBe(1);
    const [alert] = await open();
    expect(alert.kind).toBe('offline');
    expect(alert.severity).toBe('critical');
  });

  it('does not report a retired phone - offline by definition, it needs no attention', async () => {
    await makeDevice({
      lastHeartbeat: new Date(Date.now() - 30 * 60_000),
      retiredAt: new Date(),
    });

    const report = await evaluateDeviceAlerts();

    expect(report.opened).toBe(0);
    expect(await open()).toHaveLength(0);
  });

  it('retiring a phone with an open alert - it leaves the list and the alert closes', async () => {
    const d = await makeDevice({ lastHeartbeat: new Date(Date.now() - 30 * 60_000) });
    await evaluateDeviceAlerts();
    expect(await open()).toHaveLength(1);

    await db.update(devices).set({ retiredAt: new Date() }).where(eq(devices.id, d.id));

    // The UI list skips retired devices immediately — before evaluation even runs.
    expect(await listOpenAlerts()).toHaveLength(0);

    // And the next evaluation run closes the row in the database.
    const report = await evaluateDeviceAlerts();
    expect(report.closed).toBe(1);
    expect(await open()).toHaveLength(0);
  });

  it('does not repeat the same alert on subsequent runs', async () => {
    // The check runs every minute — without this one drained phone would
    // produce 60 entries an hour and teach everyone to ignore them.
    await makeDevice({ lastHeartbeat: new Date(Date.now() - 30 * 60_000) });

    await evaluateDeviceAlerts();
    const second = await evaluateDeviceAlerts();

    expect(second.opened).toBe(0);
    expect(await open()).toHaveLength(1);
  });

  it('closes the alert when the cause goes away', async () => {
    const d = await makeDevice({ lastHeartbeat: new Date(Date.now() - 30 * 60_000) });
    await evaluateDeviceAlerts();

    await db
      .update(devices)
      .set({ lastHeartbeat: new Date() })
      .where(eq(devices.id, d.id));
    const report = await evaluateDeviceAlerts();

    expect(report.closed).toBe(1);
    expect(await open()).toHaveLength(0);
  });

  it('does not warn about low battery on a phone on the charger', async () => {
    // A farm phone lives on a cable; 15% while charging is a transient state,
    // not a fault.
    await makeDevice({ batteryLevel: 15, batteryPowered: true });

    await evaluateDeviceAlerts();

    expect(await open()).toHaveLength(0);
  });

  it('warns about low battery when the phone is not charging', async () => {
    await makeDevice({ batteryLevel: 8, batteryPowered: false });

    await evaluateDeviceAlerts();

    const [alert] = await open();
    expect(alert.kind).toBe('battery_low');
    expect(alert.severity).toBe('critical');
  });

  it('warns about overheating', async () => {
    await makeDevice({ batteryTemperature: 48.5 });

    await evaluateDeviceAlerts();

    const [alert] = await open();
    expect(alert.kind).toBe('overheating');
    expect(alert.message).toContain('48.5');
  });

  it('does not add battery alerts to a phone without connectivity', async () => {
    // Readings from half an hour ago describe nothing — adding them to the
    // list would only obscure the real problem: the missing signal.
    await makeDevice({
      lastHeartbeat: new Date(Date.now() - 30 * 60_000),
      batteryLevel: 5,
      batteryPowered: false,
      batteryTemperature: 50,
    });

    await evaluateDeviceAlerts();

    const list = await open();
    expect(list).toHaveLength(1);
    expect(list[0].kind).toBe('offline');
  });

  it('reports a session held for over ten hours', async () => {
    const d = await makeDevice({ status: 'busy' });
    await db.insert(deviceSessions).values({
      deviceId: d.id,
      userId,
      status: 'active',
      startedAt: new Date(Date.now() - 12 * 3_600_000),
      lastActivityAt: new Date(),
    });

    await evaluateDeviceAlerts();

    const [alert] = await open();
    expect(alert.kind).toBe('session_stuck');
    expect(alert.message).toContain('qa@example.com');
  });

  it('stays silent when alerts are disabled', async () => {
    await makeDevice({ lastHeartbeat: new Date(Date.now() - 30 * 60_000) });
    await db.insert(appSettings).values({ key: 'alerts.enabled', value: false });

    const report = await evaluateDeviceAlerts();

    expect(report.opened).toBe(0);
    expect(await open()).toHaveLength(0);
  });

  // Turning alerts off used to freeze the list: open alerts stayed on the
  // dashboard for ever, because the evaluator returned before closing anything.
  it('disabling alerts closes the ones already open', async () => {
    await makeDevice({ lastHeartbeat: new Date(Date.now() - 30 * 60_000) });
    await evaluateDeviceAlerts();
    expect(await open()).toHaveLength(1);

    await setSetting('alerts.enabled', false, userId);
    const report = await evaluateDeviceAlerts();

    expect(report.closed).toBe(1);
    expect(await open()).toHaveLength(0);
    expect(await listOpenAlerts()).toHaveLength(0);
  });

  /**
   * Each threshold in the settings must actually move the line — otherwise the
   * settings screen offers a knob connected to nothing.
   */
  describe('thresholds from farm settings', () => {
    const kindsNow = async () => {
      await evaluateDeviceAlerts();
      return (await open()).map((a) => a.kind);
    };

    it('alerts.offlineMinutes: 10 min of silence is an alert at threshold 5, but not at 15', async () => {
      await makeDevice({ lastHeartbeat: new Date(Date.now() - 10 * 60_000) });
      expect(await kindsNow()).toContain('offline');
      await setSetting('alerts.offlineMinutes', 15, userId);
      expect(await kindsNow()).not.toContain('offline');
    });

    it('alerts.batteryPercent: 15% without charging is an alert at threshold 20, but not at 10', async () => {
      await makeDevice({ batteryLevel: 15, batteryPowered: false });
      expect(await kindsNow()).toContain('battery_low');
      await setSetting('alerts.batteryPercent', 10, userId);
      expect(await kindsNow()).not.toContain('battery_low');
    });

    it('alerts.temperatureC: 40°C is normal at threshold 45, but an alert at 35', async () => {
      await makeDevice({ batteryTemperature: 40 });
      expect(await kindsNow()).not.toContain('overheating');
      await setSetting('alerts.temperatureC', 35, userId);
      expect(await kindsNow()).toContain('overheating');
    });

    it('alerts.sessionHours: a 5 h session is normal at threshold 8, but an alert at 4', async () => {
      const d = await makeDevice({ status: 'busy' });
      await db.insert(deviceSessions).values({
        deviceId: d.id,
        userId,
        status: 'active',
        startedAt: new Date(Date.now() - 5 * 3_600_000),
        lastActivityAt: new Date(),
      });
      expect(await kindsNow()).not.toContain('session_stuck');
      await setSetting('alerts.sessionHours', 4, userId);
      expect(await kindsNow()).toContain('session_stuck');
    });
  });

  it('exposes open alerts via the API', async () => {
    await makeDevice({ lastHeartbeat: new Date(Date.now() - 30 * 60_000) });

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'qa@example.com', password: 'securePassword123' },
    });
    const token = JSON.parse(login.body).accessToken;

    await evaluateDeviceAlerts();
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/alerts',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    const { alerts } = JSON.parse(res.body);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].serial).toBeTruthy();
    expect(alerts[0].model).toBe('Galaxy A34');
  });

  /**
   * Alerts carry serial and model, so they must follow the same visibility as
   * the device list — otherwise the dashboard reveals someone else's shelf.
   */
  it('shows alerts only about phones the person can see', async () => {
    const silent = { lastHeartbeat: new Date(Date.now() - 30 * 60_000) };
    const [team] = await db.insert(teams).values({ name: 'Inny zespół' }).returning();
    const [otherPool] = await db.insert(devicePools).values({ name: 'Cudza pula', teamId: team.id }).returning();
    // One provider each: two silent phones on one provider merge into a provider alert.
    await makeDevice({ ...silent, serial: 'SER-WSPOLNY', providerId: 'p-a' });
    await makeDevice({ ...silent, serial: 'SER-KWARANTANNA', providerId: 'p-b', poolId: null });
    await makeDevice({ ...silent, serial: 'SER-CUDZY', providerId: 'p-c', poolId: otherPool.id });
    await createUser(
      { email: 'boss@example.com', name: 'Boss', password: 'securePassword123' },
      { role: 'admin' }
    );
    await evaluateDeviceAlerts();

    const serialsFor = async (email: string) => {
      const login = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email, password: 'securePassword123' },
      });
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/alerts',
        headers: { authorization: `Bearer ${JSON.parse(login.body).accessToken}` },
      });
      expect(res.statusCode).toBe(200);
      return JSON.parse(res.body).alerts.map((a: { serial: string }) => a.serial).sort();
    };

    expect(await serialsFor('qa@example.com')).toEqual(['SER-WSPOLNY']);
    expect(await serialsFor('boss@example.com')).toEqual(['SER-CUDZY', 'SER-KWARANTANNA', 'SER-WSPOLNY']);
  });

  /**
   * The details must be enough for the browser to compose the sentence itself.
   * A stored sentence froze (an hour later "silent for 18 min" still said 18)
   * and was Polish-only. The UI composes the text itself, so it needs a
   * reference point, not the result of a subtraction.
   */
  it('stores the reference point, not a computed duration', async () => {
    const seenAt = new Date(Date.now() - 30 * 60_000);
    await makeDevice({ lastHeartbeat: seenAt });

    await evaluateDeviceAlerts();

    const [alert] = await open();
    expect(alert.details).toMatchObject({ since: seenAt.toISOString() });
    expect(alert.details).not.toHaveProperty('minutes');
  });

  it('on overheating also reports the threshold it was judged against', async () => {
    await makeDevice({ batteryTemperature: 48.5 });

    await evaluateDeviceAlerts();

    const [alert] = await open();
    expect(alert.details).toMatchObject({ temperature: 48.5, threshold: 45 });
  });


  /**
   * A provider failure is one event, not thirty.
   *
   * A provider serves every phone on one machine, so its failure silences them
   * all to the second at once. It happened on the farm: three phones, three
   * identical "silent for 3 h" lines at the same time. With thirty phones, any
   * real single problem would drown in that.
   */
  describe('Whole provider gone silent', () => {
    it('reports one alert instead of one per phone', async () => {
      const longAgo = new Date(Date.now() - 30 * 60_000);
      await makeDevice({ lastHeartbeat: longAgo, providerId: 'provider-1' });
      await makeDevice({ lastHeartbeat: longAgo, providerId: 'provider-1' });
      await makeDevice({ lastHeartbeat: longAgo, providerId: 'provider-1' });

      await evaluateDeviceAlerts();

      const list = await open();
      expect(list).toHaveLength(1);
      expect(list[0].kind).toBe('provider_down');
      expect(list[0].details).toMatchObject({ providerId: 'provider-1', deviceCount: 3 });
    });

    it('a single silent phone still gets its own alert', async () => {
      // An unplugged cable is this phone's business — "provider not responding"
      // would be untrue and send someone to the wrong place.
      await makeDevice({ lastHeartbeat: new Date(Date.now() - 30 * 60_000), providerId: 'provider-1' });
      await makeDevice({ lastHeartbeat: new Date(), providerId: 'provider-1' });

      await evaluateDeviceAlerts();

      const list = await open();
      expect(list).toHaveLength(1);
      expect(list[0].kind).toBe('offline');
    });

    it('does not group a provider with a single phone', async () => {
      // With one phone, "provider not responding" and "phone not responding"
      // are the same sentence, and the latter says more.
      await makeDevice({ lastHeartbeat: new Date(Date.now() - 30 * 60_000), providerId: 'provider-sam' });

      await evaluateDeviceAlerts();

      const list = await open();
      expect(list[0].kind).toBe('offline');
    });

    it('failures of different providers are separate alerts', async () => {
      const longAgo = new Date(Date.now() - 30 * 60_000);
      await makeDevice({ lastHeartbeat: longAgo, providerId: 'provider-1' });
      await makeDevice({ lastHeartbeat: longAgo, providerId: 'provider-1' });
      await makeDevice({ lastHeartbeat: longAgo, providerId: 'provider-2' });
      await makeDevice({ lastHeartbeat: longAgo, providerId: 'provider-2' });

      await evaluateDeviceAlerts();

      const list = await open();
      expect(list).toHaveLength(2);
      expect(list.every((a) => a.kind === 'provider_down')).toBe(true);
    });

    it('the provider coming back closes the aggregate alert', async () => {
      const longAgo = new Date(Date.now() - 30 * 60_000);
      const a = await makeDevice({ lastHeartbeat: longAgo, providerId: 'provider-1' });
      const b = await makeDevice({ lastHeartbeat: longAgo, providerId: 'provider-1' });
      await evaluateDeviceAlerts();

      for (const d of [a, b]) {
        await db.update(devices).set({ lastHeartbeat: new Date() }).where(eq(devices.id, d.id));
      }
      const report = await evaluateDeviceAlerts();

      expect(report.closed).toBe(1);
      expect(await open()).toHaveLength(0);
    });
  });


  /**
   * A provider on a different version than the server.
   *
   * Worse than an outright failure: both sides come up, talk and work "almost
   * right", with symptoms surfacing at random. With providers on several
   * machines it's enough to update one and forget the other.
   */
  describe('Version mismatch', () => {
    it('reports a provider on a different version than the server', async () => {
      await makeDevice({ providerId: 'provider-1', providerVersion: '0.1.0 (stary123)' });

      await evaluateDeviceAlerts();

      const [alert] = await open();
      expect(alert.kind).toBe('version_mismatch');
      expect(alert.details).toMatchObject({ providerVersion: '0.1.0 (stary123)' });
    });

    it('stays silent when the versions match', async () => {
      const { buildInfo } = await import('../src/build-info.js');
      await makeDevice({
        providerId: 'provider-1',
        providerVersion: `${buildInfo.version} (${buildInfo.commit})`,
      });

      await evaluateDeviceAlerts();

      expect(await open()).toHaveLength(0);
    });

    it('no reported version is not a mismatch', async () => {
      // A provider from before this change, or one that hasn't reported yet —
      // that's missing information, not a problem to flag.
      await makeDevice({ providerId: 'provider-1', providerVersion: null });

      await evaluateDeviceAlerts();

      expect(await open()).toHaveLength(0);
    });

    it('does not add a mismatch to a provider that went silent', async () => {
      // We don't know a silent provider's version for sure, and its silence
      // already has its own alert — two lines about one machine is noise.
      const longAgo = new Date(Date.now() - 30 * 60_000);
      await makeDevice({ providerId: 'provider-1', providerVersion: '0.1.0 (stary)', lastHeartbeat: longAgo });
      await makeDevice({ providerId: 'provider-1', providerVersion: '0.1.0 (stary)', lastHeartbeat: longAgo });

      await evaluateDeviceAlerts();

      const list = await open();
      expect(list).toHaveLength(1);
      expect(list[0].kind).toBe('provider_down');
    });
  });


  /**
   * A phone waiting for the debugging confirmation.
   *
   * The "Allow USB debugging?" dialog comes back after a system update, a
   * factory reset and a host-key change — farm users saw it "for various
   * reasons". Until someone taps it the phone is stuck, and an offline alert
   * sent a person hunting for a cable instead of to the device's screen.
   */
  describe('Waiting for confirmation', () => {
    it('says the screen needs a tap instead of alarming about a lost signal', async () => {
      await makeDevice({
        lastHeartbeat: new Date(Date.now() - 30 * 60_000),
        connectionState: 'unauthorized',
      });

      await evaluateDeviceAlerts();

      const [alert] = await open();
      expect(alert.kind).toBe('needs_authorization');
      expect(alert.message).toMatch(/potwierdzenie debugowania/);
    });

    it('a phone without this state still reports a lost signal', async () => {
      // A fallen-out cable is a different action: a visit to the rack, not a tap.
      await makeDevice({
        lastHeartbeat: new Date(Date.now() - 30 * 60_000),
        connectionState: 'removed',
      });

      await evaluateDeviceAlerts();

      expect((await open())[0].kind).toBe('offline');
    });

    it('a confirmed phone closes the alert by itself', async () => {
      const d = await makeDevice({
        lastHeartbeat: new Date(Date.now() - 30 * 60_000),
        connectionState: 'unauthorized',
      });
      await evaluateDeviceAlerts();

      await db
        .update(devices)
        .set({ connectionState: 'device', lastHeartbeat: new Date() })
        .where(eq(devices.id, d.id));
      const report = await evaluateDeviceAlerts();

      expect(report.closed).toBe(1);
      expect(await open()).toHaveLength(0);
    });
  });

});
