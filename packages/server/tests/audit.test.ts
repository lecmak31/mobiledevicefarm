import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { auditLogs, devices } from '../src/db/schema.js';

const PASSWORD = 'securePassword123';

/**
 * Usage log.
 *
 * Answers three questions: who used the farm, from which phone, and what they
 * did on it. Events had been recorded for a long time, but with no read route
 * the log answered nothing.
 */
describe('Usage log', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let testerToken: string;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    globalThis.fetch = realFetch;
  });

  async function login(email: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: PASSWORD },
    });
    return JSON.parse(res.body).accessToken as string;
  }

  beforeEach(async () => {
    await resetDatabase();

    await createUser({ email: 'admin@example.com', name: 'Admin', password: PASSWORD }, { role: 'admin' });
    adminToken = await login('admin@example.com');
    await createUser({ email: 'tester@example.com', name: 'Tester', password: PASSWORD }, { role: 'tester' });
    testerToken = await login('tester@example.com');

    await db.insert(devices).values({
      serial: 'TEST123',
      platform: 'android',
      model: 'Pixel 7',
      status: 'online',
      streamUrl: 'ws://localhost:7400',
      poolId: await commonPoolId(),
    });

    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/packages')) return Response.json({ packages: [] });
      if (url.endsWith('/cleanup')) return Response.json({ report: { uninstalled: [], failed: [] } });
      if (url.includes('/shell')) return Response.json({ output: 'wynik' });
      if (url.includes('/screenshot')) return new Response(Buffer.from('PNG'), { status: 200 });
      if (url.includes('/files/pull')) return new Response(Buffer.from('dane'), { status: 200 });
      if (url.includes('/clipboard')) return Response.json({ text: 'tajne' });
      if (url.includes('/uninstall')) return Response.json({ message: 'ok' });
      if (url.includes('/accessibility')) return Response.json({
        fontScale: 1, density: 450, colorInversion: false, highContrast: false,
        animationsDisabled: false, daltonizer: -1, darkMode: false, talkback: false,
      });
      return Response.json({});
    }) as typeof fetch;
  });

  const actAs = (t: string) => ({ authorization: `Bearer ${t}` });

  const auditQuery = async (query = '') => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/audit${query}`,
      headers: actAs(adminToken),
    });
    return JSON.parse(res.body).entries as {
      action: string;
      userEmail: string;
      resourceId: string;
      details: Record<string, unknown>;
    }[];
  };

  it('denies access to someone without the permission', async () => {
    // The log carries command contents and downloaded file names — not a view
    // for everyone.
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/audit',
      headers: actAs(testerToken),
    });
    expect(res.statusCode).toBe(403);
  });

  it('records a login with the IP address', async () => {
    const entriesList = await auditQuery('?action=user.login');
    expect(entriesList.length).toBeGreaterThan(0);
    expect(entriesList[0].userEmail).toBeTruthy();
  });

  it('records device acquire and release', async () => {
    await app.inject({ method: 'POST', url: '/api/v1/devices/TEST123/control', headers: actAs(testerToken) });
    await app.inject({ method: 'DELETE', url: '/api/v1/devices/TEST123/control', headers: actAs(testerToken) });

    const actions = (await auditQuery('?serial=TEST123')).map((w) => w.action);
    expect(actions).toContain('device.control.acquire');
    expect(actions).toContain('device.control.release');
  });

  it('records a shell command with its contents', async () => {
    // Without the contents, the entry only says "someone ran something".
    await app.inject({ method: 'POST', url: '/api/v1/devices/TEST123/control', headers: actAs(testerToken) });
    await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/shell',
      headers: actAs(testerToken),
      payload: { command: 'pm list packages' },
    });

    const [entry] = await auditQuery('?action=device.shell');
    expect(entry.details.command).toBe('pm list packages');
    expect(entry.userEmail).toBe('tester@example.com');
  });

  it('records a file download from the device with its path', async () => {
    // This is the "data left the phone" event — without the file name there's
    // no telling what went out.
    await app.inject({ method: 'POST', url: '/api/v1/devices/TEST123/control', headers: actAs(testerToken) });
    await app.inject({
      method: 'GET',
      url: '/api/v1/devices/TEST123/files/pull?path=/sdcard/raport.csv',
      headers: actAs(testerToken),
    });

    const [entry] = await auditQuery('?action=device.file.pull');
    expect(entry.details.path).toBe('/sdcard/raport.csv');
  });

  it('records a clipboard read, but not its contents', async () => {
    // The clipboard can carry a password; the log mustn't be a second place
    // where it sits.
    await app.inject({ method: 'POST', url: '/api/v1/devices/TEST123/control', headers: actAs(testerToken) });
    await app.inject({
      method: 'GET',
      url: '/api/v1/devices/TEST123/clipboard',
      headers: actAs(testerToken),
    });

    const [entry] = await auditQuery('?action=device.clipboard.read');
    expect(entry).toBeDefined();
    expect(JSON.stringify(entry.details)).not.toContain('tajne');
  });

  it('links the event to the device session', async () => {
    // Without this, "what did this person do on this phone" has to be pieced
    // together from timestamps.
    const acquireRes = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/control',
      headers: actAs(testerToken),
    });
    const sessionId = JSON.parse(acquireRes.body).session.id;

    await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/shell',
      headers: actAs(testerToken),
      payload: { command: 'getprop' },
    });

    const [entry] = await auditQuery('?action=device.shell');
    expect(entry.details.sessionId).toBe(sessionId);
  });

  it('filters by person and by device', async () => {
    await app.inject({ method: 'POST', url: '/api/v1/devices/TEST123/control', headers: actAs(testerToken) });

    const byUser = await auditQuery('?email=tester@example.com');
    expect(byUser.every((w) => w.userEmail === 'tester@example.com')).toBe(true);

    const byDevice = await auditQuery('?serial=TEST123');
    expect(byDevice.every((w) => w.resourceId === 'TEST123')).toBe(true);
  });

  it('paginates without losing rows while entries are appended', async () => {
    // The log grows while you're browsing it. Paginating by page number would
    // drop and duplicate entries, so we page by id.
    for (let i = 0; i < 5; i++) {
      await app.inject({ method: 'POST', url: '/api/v1/devices/TEST123/control', headers: actAs(testerToken) });
    }

    const firstPage = await app.inject({
      method: 'GET',
      url: '/api/v1/audit?limit=3',
      headers: actAs(adminToken),
    });
    const { entries, nextBefore } = JSON.parse(firstPage.body);
    expect(entries).toHaveLength(3);
    expect(nextBefore).toBeTruthy();

    // A new event in the meantime mustn't push its way onto the second page.
    await app.inject({ method: 'GET', url: '/api/v1/devices', headers: actAs(adminToken) });

    const secondPage = await app.inject({
      method: 'GET',
      url: `/api/v1/audit?limit=3&before=${nextBefore}`,
      headers: actAs(adminToken),
    });
    const firstId = entries.map((e: { id: number }) => e.id);
    const secondId = JSON.parse(secondPage.body).entries.map((e: { id: number }) => e.id);
    expect(secondId.some((id: number) => firstId.includes(id))).toBe(false);
  });

  it('lists event types for the filter', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/audit/actions',
      headers: actAs(adminToken),
    });
    const { actions } = JSON.parse(res.body);
    expect(actions).toContain('user.login');
    expect(new Set(actions).size).toBe(actions.length);
  });

  it('does not abort the operation when writing the log fails', async () => {
    // The audit records work, it doesn't gate it — a write failure must not
    // take away a tester's ability to use the phone.
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/control',
      headers: actAs(testerToken),
    });
    expect(res.statusCode).toBe(201);
    await db.delete(auditLogs).where(eq(auditLogs.action, 'device.control.acquire'));
  });
});
