import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { deviceUrl, isDeviceSerial, InvalidSerialError } from '../src/provider-url.js';
import { resetDatabase } from './helpers/db.js';
import { createUser } from './helpers/users.js';

const PASSWORD = 'securePassword123';

/**
 * A serial from the request path ends up in a request to a provider API, which
 * trusts the server. It must not be able to point that request anywhere else.
 */
describe('Device serial in provider URLs', () => {
  it('accepts the serials adb and go-ios report', () => {
    for (const serial of [
      'RZCW82JZ5EK',
      'emulator-5554',
      '192.168.1.20:5555',
      '00008150-001131CA1AE1401C',
      '69ba215eace95a0a6a568bdf0e0aa749cf1ca7e9',
      'E2E-GUI.local_1',
    ]) {
      expect(isDeviceSerial(serial), serial).toBe(true);
    }
  });

  it('rejects anything that could change the path, query or host', () => {
    for (const serial of ['', '../health', 'a/b', 'x?y=1', 'x#y', '.hidden', 'a b', 'a%2Fb', '-flag', 'x'.repeat(129)]) {
      expect(isDeviceSerial(serial), serial).toBe(false);
    }
    expect(isDeviceSerial(undefined)).toBe(false);
    expect(isDeviceSerial(42)).toBe(false);
  });

  it('builds the device path with the serial as one encoded segment', () => {
    expect(deviceUrl('http://127.0.0.1:28003', '192.168.1.20:5555')).toBe(
      'http://127.0.0.1:28003/devices/192.168.1.20%3A5555'
    );
    expect(() => deviceUrl('http://127.0.0.1:28003', '../health')).toThrow(InvalidSerialError);
  });

  describe('API routes', () => {
    let app: FastifyInstance;
    let token: string;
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

    beforeEach(async () => {
      await resetDatabase();
      await createUser({ email: 'admin@example.com', name: 'admin', password: PASSWORD }, { role: 'admin' });
      token = JSON.parse(
        (await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { login: 'admin@example.com', password: PASSWORD },
        })).body
      ).accessToken;
      providerCalls = [];
      globalThis.fetch = (async (input: unknown) => {
        providerCalls.push(String(input));
        return Response.json({});
      }) as typeof fetch;
    });

    it('an encoded ../ in the serial is refused before anything reaches the provider', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/devices/..%2Fhealth/apps',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'invalid_serial' });
      expect(providerCalls).toEqual([]);
    });

    it('also on the iOS routes', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/ios/..%2F..%2Fhealthz/info',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
      expect(providerCalls).toEqual([]);
    });
  });
});
