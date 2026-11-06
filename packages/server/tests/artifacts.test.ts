import {
  describe, it, expect, beforeAll, afterAll, beforeEach, afterEach,
} from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users, devices, sessionArtifacts } from '../src/db/schema.js';
import { setSetting } from '../src/services/settings.service.js';

const PASSWORD = 'securePassword123';

/**
 * Session artifacts (logcat).
 *
 * The provider is a stub — we check the server's decisions: whether to collect
 * at all, what to store, who to show it to, and what to do when the file is gone.
 *
 * The property we care about most: an artifact is a bonus. A collection failure
 * must not block acquiring or releasing the device, or the user would be stuck
 * with a phone they can't hand back.
 */
describe('Artefakty sesji', () => {
  let app: FastifyInstance;
  let token: string;
  let otherToken: string;
  let adminToken: string;
  let providerCalls: string[];
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    globalThis.fetch = realFetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  async function login(email: string) {
    await createUser({ email, name: email, password: PASSWORD });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: PASSWORD },
    });
    return JSON.parse(res.body).accessToken as string;
  }

  beforeEach(async () => {
    await resetDatabase();
    token = await login('qa@example.com');
    otherToken = await login('inny@example.com');
    await login('admin@example.com');
    await db.update(users).set({ role: 'admin' }).where(eq(users.email, 'admin@example.com'));
    adminToken = await login('admin@example.com');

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

  /** Provider stub: packages, cleanup, and logcat collection. */
  function stubProvider(opts: {
    lineCount?: number;
    sizeBytes?: number;
    stopFails?: boolean;
    fileGone?: boolean;
  } = {}) {
    globalThis.fetch = (async (input: any) => {
      const url = String(input);
      providerCalls.push(url);

      if (url.endsWith('/packages')) return Response.json({ packages: [] });
      if (url.endsWith('/cleanup')) return Response.json({ report: { uninstalled: [], failed: [] } });
      if (url.endsWith('/logcat-capture/start')) return Response.json({ started: true });
      if (url.endsWith('/logcat-capture/stop')) {
        if (opts.stopFails) return new Response('boom', { status: 500 });
        return Response.json({
          result: {
            sizeBytes: opts.sizeBytes ?? 4096,
            lineCount: opts.lineCount ?? 120,
          },
        });
      }
      if (url.includes('/artifacts/logcat/')) {
        if (opts.fileGone) return new Response('brak', { status: 404 });
        return new Response(Buffer.from('spakowane-bajty'), { status: 200 });
      }
      return Response.json({});
    }) as typeof fetch;
  }

  const acquire = (t = token) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${t}` },
    });

  const release = (t = token) =>
    app.inject({
      method: 'DELETE',
      url: '/api/v1/devices/TEST123/control',
      headers: { authorization: `Bearer ${t}` },
    });

  const list = (t: string) =>
    app.inject({
      method: 'GET',
      url: '/api/v1/artifacts',
      headers: { authorization: `Bearer ${t}` },
    });

  async function fullSession(t = token) {
    expect((await acquire(t)).statusCode).toBe(201);
    expect((await release(t)).statusCode).toBe(200);
  }

  it('zbiera logcat przez całą sesję i zapisuje wskaźnik', async () => {
    stubProvider({ sizeBytes: 9001, lineCount: 300 });
    await fullSession();

    expect(providerCalls.some((u) => u.endsWith('/logcat-capture/start'))).toBe(true);
    expect(providerCalls.some((u) => u.endsWith('/logcat-capture/stop'))).toBe(true);

    const [artifact] = await db.select().from(sessionArtifacts);
    expect(artifact).toMatchObject({ kind: 'logcat', sizeBytes: 9001, lineCount: 300 });
  });

  it('nie zapisuje pustego logu', async () => {
    // An entry promising a file that holds nothing is worse than no entry:
    // the user downloads it and gets nothing.
    stubProvider({ lineCount: 0 });
    await fullSession();
    expect(await db.select().from(sessionArtifacts)).toHaveLength(0);
  });

  it('nie zbiera nic, gdy administrator wyłączył logcat', async () => {
    await setSetting('artifacts.logcat.enabled', false);
    stubProvider();
    await fullSession();

    expect(providerCalls.some((u) => u.includes('logcat-capture'))).toBe(false);
    expect(await db.select().from(sessionArtifacts)).toHaveLength(0);
  });

  it('awaria providera nie blokuje zwolnienia urządzenia', async () => {
    stubProvider({ stopFails: true });
    await acquire();
    const res = await release();

    expect(res.statusCode).toBe(200);
    expect(await db.select().from(sessionArtifacts)).toHaveLength(0);
  });

  it('nieosiągalny provider nie blokuje przejęcia urządzenia', async () => {
    globalThis.fetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;

    expect((await acquire()).statusCode).toBe(201);
  });

  it('użytkownik widzi swoje artefakty', async () => {
    stubProvider();
    await fullSession();

    const { artifacts } = JSON.parse((await list(token)).body);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0].serial).toBe('TEST123');
  });

  it('nie pokazuje cudzych artefaktów', async () => {
    // A session log contains everything the other person did — including
    // what they typed into the app.
    stubProvider();
    await fullSession();

    const { artifacts } = JSON.parse((await list(otherToken)).body);
    expect(artifacts).toHaveLength(0);
  });

  it('administrator widzi wszystkie artefakty', async () => {
    stubProvider();
    await fullSession();

    const { artifacts } = JSON.parse((await list(adminToken)).body);
    expect(artifacts).toHaveLength(1);
  });

  it('nie pozwala pobrać cudzego artefaktu', async () => {
    stubProvider();
    await fullSession();
    const [artifact] = await db.select().from(sessionArtifacts);

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/artifacts/${artifact.id}/download`,
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect(res.statusCode).toBe(404);
  });

  it('pobiera własny artefakt', async () => {
    stubProvider();
    await fullSession();
    const [artifact] = await db.select().from(sessionArtifacts);

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/artifacts/${artifact.id}/download`,
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('gzip');
    expect(res.headers['content-disposition']).toContain('TEST123');
  });

  it('zwraca 410, gdy plik zniknął z providera', async () => {
    // The database entry outlives the file. We say so explicitly instead of
    // handing back an empty file that looks like a valid log.
    stubProvider();
    await fullSession();
    const [artifact] = await db.select().from(sessionArtifacts);

    stubProvider({ fileGone: true });
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/artifacts/${artifact.id}/download`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(410);
  });
});
