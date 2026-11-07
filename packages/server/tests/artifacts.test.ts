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
import { pruneArtifacts } from '../src/services/artifact.service.js';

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
  /** Request bodies by URL suffix — to check what the server told the provider. */
  let providerBodies: Record<string, unknown>;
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
    providerBodies = {};
  });

  /** Provider stub: packages, cleanup, and logcat collection. */
  function stubProvider(opts: {
    lineCount?: number;
    sizeBytes?: number;
    stopFails?: boolean;
    fileGone?: boolean;
    crashCount?: number;
    eventCount?: number;
  } = {}) {
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = String(input);
      providerCalls.push(url);
      if (typeof init?.body === 'string') {
        providerBodies[url.split('/').slice(-2).join('/')] = JSON.parse(init.body);
      }
      if (url.endsWith('/recording/start')) return Response.json({ started: true });
      if (url.endsWith('/recording/stop')) {
        return Response.json({ result: { sizeBytes: 512, eventCount: opts.eventCount ?? 7 } });
      }

      if (url.endsWith('/packages')) return Response.json({ packages: [] });
      if (url.endsWith('/cleanup')) return Response.json({ report: { uninstalled: [], failed: [] } });
      if (url.endsWith('/logcat-capture/start')) return Response.json({ started: true });
      if (url.endsWith('/logcat-capture/stop')) {
        if (opts.stopFails) return new Response('boom', { status: 500 });
        return Response.json({
          result: {
            sizeBytes: opts.sizeBytes ?? 4096,
            lineCount: opts.lineCount ?? 120,
            crashCount: opts.crashCount ?? 0,
            crashBytes: 333,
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
  /**
   * Each artifact setting decides what the server asks the provider for and what it
   * stores — the settings screen promises exactly that.
   */
  describe('ustawienia artefaktów', () => {
    const kinds = async () => (await db.select().from(sessionArtifacts)).map((a) => a.kind).sort();
    // updated_by references a user, so a real account sets it.
    const set = async (key: Parameters<typeof setSetting>[0], value: boolean) =>
      setSetting(key, value, (await db.select().from(users).limit(1))[0].id);

    it('crash (domyślnie włączone): zapisuje wpis o wywrotkach z logu', async () => {
      stubProvider({ crashCount: 2 });
      await fullSession();
      expect(await kinds()).toEqual(['crash', 'logcat']);
      const crash = (await db.select().from(sessionArtifacts)).find((a) => a.kind === 'crash');
      expect(crash).toMatchObject({ lineCount: 2, sizeBytes: 333 });
    });

    it('crash wyłączone: zostaje sam logcat', async () => {
      await set('artifacts.crash.enabled', false);
      stubProvider({ crashCount: 2 });
      await fullSession();
      expect(await kinds()).toEqual(['logcat']);
    });

    it('logcat wyłączony: provider nawet nie zaczyna zbierać', async () => {
      await set('artifacts.logcat.enabled', false);
      stubProvider();
      await fullSession();
      expect(providerCalls.some((u) => u.includes('/logcat-capture/'))).toBe(false);
      expect(await kinds()).toEqual([]);
    });

    it('dziennik akcji (domyślnie wyłączony): nic nie jest nagrywane', async () => {
      stubProvider();
      await fullSession();
      expect(providerCalls.some((u) => u.includes('/recording/'))).toBe(false);
      expect(await kinds()).toEqual(['logcat']);
    });

    it('dziennik akcji włączony: nagrywa od przejęcia do zwolnienia i zapisuje artefakt', async () => {
      await set('artifacts.actions.enabled', true);
      stubProvider({ eventCount: 9 });
      await fullSession();
      expect(providerCalls.some((u) => u.endsWith('/TEST123/recording/start'))).toBe(true);
      expect(providerCalls.some((u) => u.endsWith('/TEST123/recording/stop'))).toBe(true);
      const actions = (await db.select().from(sessionArtifacts)).find((a) => a.kind === 'actions');
      expect(actions).toMatchObject({ lineCount: 9, sizeBytes: 512 });
      expect(providerBodies['recording/start']).toMatchObject({ redact: false });
    });

    it('ukrywanie haseł: provider dostaje polecenie redakcji', async () => {
      await set('artifacts.actions.enabled', true);
      await set('artifacts.actions.redactPasswords', true);
      stubProvider();
      await fullSession();
      expect(providerBodies['recording/start']).toMatchObject({ redact: true });
    });

    it('retencja: usuwa wpisy starsze niż ustawiona liczba dni i każe providerowi zrobić to samo', async () => {
      stubProvider();
      await fullSession();
      await db.update(sessionArtifacts).set({ createdAt: new Date(Date.now() - 10 * 86_400_000) });
      // Default 14 days: a 10-day-old entry stays.
      expect(await pruneArtifacts()).toBe(0);
      await setSetting('artifacts.retentionDays', 7, (await db.select().from(users).limit(1))[0].id);
      expect(await pruneArtifacts()).toBe(1);
      expect(await db.select().from(sessionArtifacts)).toHaveLength(0);
      expect(providerBodies['artifacts/prune']).toEqual({ days: 7 });
    });

    it('ukrywanie haseł bez włączonego dziennika niczego nie uruchamia', async () => {
      await set('artifacts.actions.redactPasswords', true);
      stubProvider();
      await fullSession();
      expect(providerCalls.some((u) => u.includes('/recording/'))).toBe(false);
    });
  });
});
