import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users, devices, deviceSessions, auditLogs } from '../src/db/schema.js';

/**
 * Cleaning up a device between sessions.
 *
 * The provider is swapped for a fetch stub — we test the server's decisions
 * (when to snapshot, what to send, what to store), not ADB behavior. Key
 * property: a provider failure must not block releasing the device, or the user
 * would be stuck with a phone they can't hand back.
 */
describe('Device cleanup after a session', () => {
  let app: FastifyInstance;
  let accessToken: string;
  let providerCalls: { url: string; body: unknown }[];
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    app.close();
    globalThis.fetch = realFetch;
  });

  beforeEach(async () => {
    await resetDatabase();

    await createUser({ email: 'qa@example.com', name: 'QA', password: 'securePassword123' });
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'qa@example.com', password: 'securePassword123' },
    });
    accessToken = JSON.parse(loginRes.body).accessToken;

    await db.insert(devices).values({
      poolId: await commonPoolId(),
      poolId: await commonPoolId(),
      serial: 'TEST123',
      platform: 'android',
      model: 'Pixel 7',
      status: 'online',
      streamUrl: 'ws://localhost:7400',
    });

    providerCalls = [];
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** Provider stub: package snapshot + cleanup report. */
  function stubProvider(opts: {
    packages?: string[];
    failPackages?: boolean;
    failCleanup?: boolean;
  }) {
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(init.body) : undefined;
      providerCalls.push({ url, body });

      if (url.endsWith('/packages')) {
        if (opts.failPackages) return new Response('boom', { status: 500 });
        return Response.json({ packages: opts.packages ?? [] });
      }
      if (url.endsWith('/cleanup')) {
        if (opts.failCleanup) return new Response('boom', { status: 500 });
        const baseline: string[] = body?.baseline ?? [];
        return Response.json({
          report: {
            uninstalled: (opts.packages ?? []).filter((p) => !baseline.includes(p)),
            failed: [],
            clipboardCleared: true,
            returnedHome: true,
            durationMs: 42,
          },
        });
      }
      return Response.json({});
    }) as typeof fetch;
  }

  const acquire = () =>
    app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${accessToken}` },
    });

  const release = () =>
    app.inject({
      method: 'DELETE',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${accessToken}` },
    });

  it('saves a package snapshot when the device is acquired', async () => {
    stubProvider({ packages: ['com.example.app'] });

    const res = await acquire();
    expect(res.statusCode).toBe(201);

    const [session] = await db.select().from(deviceSessions);
    expect(session.metadata?.packageBaseline).toEqual(['com.example.app']);
    expect(providerCalls.some((c) => c.url.endsWith('/packages'))).toBe(true);
  });

  it('sends the snapshot to the provider on release and saves the report', async () => {
    stubProvider({ packages: ['com.example.app'] });
    await acquire();

    // A second app was installed during the session.
    stubProvider({ packages: ['com.example.app', 'com.example.wgrana-w-sesji'] });
    const res = await release();

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.cleanup.uninstalled).toEqual(['com.example.wgrana-w-sesji']);

    const cleanupCall = providerCalls.find((c) => c.url.endsWith('/cleanup'));
    expect((cleanupCall?.body as any).baseline).toEqual(['com.example.app']);

    const [session] = await db.select().from(deviceSessions);
    expect((session.metadata?.cleanup as any).uninstalled).toEqual([
      'com.example.wgrana-w-sesji',
    ]);
  });

  it('without a snapshot does not uninstall, but still silences the phone', async () => {
    /**
     * Without a reference point, removing "everything not on the list" would
     * wipe apps permanently installed by the admin — so the snapshot governs
     * UNINSTALLING only.
     *
     * The rest of the cleanup doesn't need it: stopping playback and closing the
     * tester's app must work even when the package-list snapshot failed.
     * Otherwise a single failed read leaves a phone still playing.
     */
    stubProvider({ failPackages: true });
    await acquire();

    stubProvider({ packages: ['com.example.cokolwiek'] });
    const res = await release();

    expect(res.statusCode).toBe(200);

    const cleanupCall = providerCalls.find((c) => c.url.endsWith('/cleanup'));
    expect(cleanupCall, 'sprzątanie w ogóle nie ruszyło').toBeDefined();
    expect(
      (cleanupCall!.body as { baseline: unknown }).baseline,
      'bez migawki nie wolno niczego odinstalować'
    ).toBeNull();
  });

  it('releases the device even when the provider does not respond', async () => {
    stubProvider({ packages: ['com.example.app'] });
    await acquire();

    stubProvider({ packages: ['com.example.app'], failCleanup: true });
    const res = await release();

    // Key point: the user hands back the device despite the cleanup failure.
    expect(res.statusCode).toBe(200);
    const [device] = await db
      .select()
      .from(devices)
      .where(eq(devices.serial, 'TEST123'));
    expect(device.status).toBe('online');
  });

  it('records the cleanup result in the audit log', async () => {
    stubProvider({ packages: [] });
    await acquire();
    stubProvider({ packages: ['com.example.smiec'] });
    await release();

    await new Promise((r) => setTimeout(r, 100));
    const logs = await db.select().from(auditLogs);
    const releaseLog = logs.find((l) => l.action === 'device.control.release');
    expect((releaseLog?.details as any).cleanup.uninstalled).toEqual([
      'com.example.smiec',
    ]);
  });
});
