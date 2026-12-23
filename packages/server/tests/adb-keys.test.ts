import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { db } from '../src/db/client.js';
import { resetDatabase, commonPoolId } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { users, devices, deviceSessions, auditLogs, adbKeys } from '../src/db/schema.js';
import { parseAdbPublicKey, InvalidAdbKeyError } from '@mdf/shared/adb-key';

/**
 * Builds a valid Android RSAPublicKey structure (the same one in
 * ~/.android/adbkey.pub). The parser checks the byte layout, so for tests a
 * structure of the right sizes is enough — it needn't be a key that can
 * actually sign anything.
 *
 * Layout: len(4) | n0inv(4) | n[len] | rr[len] | exponent(4)
 */
function makeAdbKey(seed: number, comment = 'test@host'): string {
  const words = 64; // 2048 bits
  const len = words * 4;
  const struct = Buffer.alloc(4 + 4 + len + len + 4);

  struct.writeUInt32LE(words, 0);
  struct.writeUInt32LE(0xdeadbeef, 4);
  for (let i = 0; i < len; i++) {
    struct[8 + i] = (seed + i) % 256;
    struct[8 + len + i] = (seed + i * 7) % 256;
  }
  struct.writeUInt32LE(65537, 8 + len + len);

  return `${struct.toString('base64')} ${comment}`;
}

describe('ADB key parsing', () => {
  it('computes the fingerprint and modulus from a valid key', () => {
    const parsed = parseAdbPublicKey(makeAdbKey(1));

    expect(parsed.fingerprint).toMatch(/^([0-9a-f]{2}:){15}[0-9a-f]{2}$/);
    expect(parsed.comment).toBe('test@host');
    expect(parsed.modulus).toMatch(/^[0-9a-f]+$/);
    expect(parsed.publicKey).not.toContain(' ');
  });

  it('gives the same fingerprint for the same key', () => {
    expect(parseAdbPublicKey(makeAdbKey(7)).fingerprint).toBe(
      parseAdbPublicKey(makeAdbKey(7)).fingerprint
    );
  });

  it('tells different keys apart', () => {
    expect(parseAdbPublicKey(makeAdbKey(1)).fingerprint).not.toBe(
      parseAdbPublicKey(makeAdbKey(2)).fingerprint
    );
  });

  it('tolerates whitespace and a missing comment', () => {
    const key = makeAdbKey(3, '');
    expect(parseAdbPublicKey(`\n  ${key.trim()}  \n`).fingerprint).toBe(
      parseAdbPublicKey(key).fingerprint
    );
  });

  it.each([
    ['empty', '   '],
    ['not base64', 'to nie jest klucz'],
    ['OpenSSH key', 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQ user@host'],
    ['truncated structure', Buffer.alloc(20).toString('base64')],
    // Valid-looking base64 shorter than the 4-byte header used to throw RangeError → HTTP 500.
    ['short base64 with a "comment"', 'this is not a key'],
    ['short base64', 'QUFB'],
    ['structure without a modulus', Buffer.alloc(12).toString('base64')],
  ])('rejects %s', (_label, input) => {
    expect(() => parseAdbPublicKey(input)).toThrow(InvalidAdbKeyError);
  });
});

describe('ADB keys - API', () => {
  let app: FastifyInstance;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  async function registerAndLogin(email: string): Promise<string> {
    await createUser({ email, name: email, password: 'securePassword123' });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: 'securePassword123' },
    });
    return JSON.parse(res.body).accessToken;
  }

  beforeEach(async () => {
    await resetDatabase();

    tokenA = await registerAndLogin('a@example.com');
    tokenB = await registerAndLogin('b@example.com');
  });

  const addKey = (token: string, key: string, title?: string) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/user/adb-keys',
      headers: { authorization: `Bearer ${token}` },
      payload: { publicKey: key, title },
    });

  const listKeys = (token: string) =>
    app.inject({
      method: 'GET',
      url: '/api/v1/user/adb-keys',
      headers: { authorization: `Bearer ${token}` },
    });

  it('adds a key and returns the fingerprint', async () => {
    const res = await addKey(tokenA, makeAdbKey(11), 'laptop');
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).key.fingerprint).toMatch(/^[0-9a-f]{2}:/);
  });

  it('uses the comment from the key when no name is given', async () => {
    await addKey(tokenA, makeAdbKey(12, 'user@laptop'));
    const keys = JSON.parse((await listKeys(tokenA)).body).keys;
    expect(keys[0].title).toBe('user@laptop');
  });

  it('rejects an invalid key with a readable message', async () => {
    const res = await addKey(tokenA, 'ssh-rsa AAAAB3NzaC1yc2E user@host');
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toContain('adbkey.pub');
    expect(JSON.parse(res.body).code).toBe('invalid_adb_key');
  });

  it('does not allow adding the same key twice', async () => {
    const key = makeAdbKey(13);
    expect((await addKey(tokenA, key)).statusCode).toBe(201);
    const res = await addKey(tokenA, key);
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body)).toMatchObject({
      code: 'adb_key_already_added',
      error: 'Ten klucz jest już dodany',
    });
  });

  it("does not allow registering someone else's key on your own account", async () => {
    // The key decides identity on connect — the same key on two accounts would
    // mean there's no telling who actually connected.
    const key = makeAdbKey(14);
    await addKey(tokenA, key);
    const res = await addKey(tokenB, key);
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).error).toContain('innym koncie');
    expect(JSON.parse(res.body).code).toBe('adb_key_taken');
  });

  it('shows only your own keys', async () => {
    await addKey(tokenA, makeAdbKey(15));
    await addKey(tokenB, makeAdbKey(16));

    expect(JSON.parse((await listKeys(tokenA)).body).keys).toHaveLength(1);
    expect(JSON.parse((await listKeys(tokenB)).body).keys).toHaveLength(1);
  });

  it("does not allow deleting someone else's key", async () => {
    await addKey(tokenA, makeAdbKey(17));
    const [key] = JSON.parse((await listKeys(tokenA)).body).keys;

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/user/adb-keys/${key.id}`,
      headers: { authorization: `Bearer ${tokenB}` },
    });

    expect(res.statusCode).toBe(404);
    expect(JSON.parse((await listKeys(tokenA)).body).keys).toHaveLength(1);
  });

  it('refuses to enable remote ADB without a registered key', async () => {
    // The most important property of the whole feature: the bridge mustn't
    // start in open mode, as it would give anyone on the network a shell on the phone.
    await db.insert(devices).values({
      poolId: await commonPoolId(),
      serial: 'TEST123',
      platform: 'android',
      status: 'online',
      streamUrl: 'ws://localhost:7400',
    });

    // Enabling remote ADB is control — it requires holding the phone. We give
    // user A an active session so the request reaches the real check (missing
    // key) instead of bouncing off the lack of a checkout (403).
    const [dev] = await db
      .select({ id: devices.id })
      .from(devices)
      .where(eq(devices.serial, 'TEST123'));
    const [userA] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, 'a@example.com'));
    await db.insert(deviceSessions).values({ deviceId: dev.id, userId: userA.id, status: 'active' });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/TEST123/remote-debug/enable',
      headers: { authorization: `Bearer ${tokenA}` },
    });

    expect(res.statusCode).toBe(412);
    expect(JSON.parse(res.body).code).toBe('no_adb_keys');
  });
});
