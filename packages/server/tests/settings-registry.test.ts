import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';
import { resetDatabase } from './helpers/db.js';
import { createUser } from './helpers/users.js';
import { SETTINGS, type SettingKey } from '../src/services/settings.service.js';

const PASSWORD = 'securePassword123';

type Def = {
  default: unknown;
  type: 'boolean' | 'number' | 'text' | 'enum' | 'enumList' | 'packageList';
  min?: number;
  max?: number;
  maxLength?: number;
  values?: readonly string[];
};

/** Values the API must accept for a setting — boundaries included. */
function validSamples(def: Def): unknown[] {
  switch (def.type) {
    case 'boolean': return [!def.default];
    case 'number': return [def.min, def.max].filter((v) => v !== undefined);
    case 'text': return ['', 'x'.repeat(def.maxLength ?? 10)];
    case 'enum': return [...(def.values ?? [])];
    case 'enumList': return [[], [def.values![0]]];
    case 'packageList': return [[], ['com.example.app', 'com.example.other']];
  }
}

/** Values the API must refuse — wrong type, one past each limit, unknown entries. */
function invalidSamples(def: Def): unknown[] {
  switch (def.type) {
    case 'boolean': return ['yes', 1, null];
    case 'number': return [
      'x', null,
      ...(def.min !== undefined ? [def.min - 1] : []),
      ...(def.max !== undefined ? [def.max + 1] : []),
    ];
    case 'text': return [123, null, 'x'.repeat((def.maxLength ?? 10) + 1)];
    case 'enum': return ['nope', 1];
    case 'enumList': return ['x', ['/no-such-tab']];
    case 'packageList': return ['com.example.app', ['not a package'], ['com.example.app', 42]];
  }
}

/**
 * Where each setting's EFFECT is tested (paths relative to packages/). A new key
 * fails the guard below until someone points it at a test of what it changes —
 * a knob on the settings screen connected to nothing is the bug this prevents.
 */
const EFFECT_TESTS: Record<SettingKey, string[]> = {
  'artifacts.logcat.enabled': ['server/tests/artifacts.test.ts'],
  'artifacts.crash.enabled': ['server/tests/artifacts.test.ts'],
  'sms.reader.enabled': ['server/tests/device-settings.test.ts'],
  'artifacts.actions.enabled': ['server/tests/artifacts.test.ts', 'server/tests/ios-session.test.ts'],
  'artifacts.actions.redactPasswords': ['server/tests/artifacts.test.ts'],
  'artifacts.retentionDays': ['server/tests/artifacts.test.ts'],
  'recording.maxMinutes': ['server/tests/device-settings.test.ts'],
  'auth.signup.enabled': ['server/tests/signup.test.ts'],
  'auth.identifierLabel': ['server/tests/public-info.test.ts'],
  'announcement.enabled': ['server/tests/public-info.test.ts'],
  'announcement.text': ['server/tests/public-info.test.ts'],
  'announcement.level': ['server/tests/public-info.test.ts'],
  'nav.hidden': ['server/tests/settings.test.ts'],
  'apps.pinned': ['web/tests/screens/device-control.test.tsx'],
  'apps.openUrlDefault': ['gui-tests/tests/admin-logs-settings.spec.ts'],
  'cleanup.keepRunning': ['server/tests/device-settings.test.ts', 'server/tests/ios-session.test.ts'],
  'cleanup.keepInstalled': ['server/tests/device-settings.test.ts', 'server/tests/ios-session.test.ts'],
  'alerts.enabled': ['server/tests/device-alerts.test.ts'],
  'alerts.offlineMinutes': ['server/tests/device-alerts.test.ts'],
  'alerts.batteryPercent': ['server/tests/device-alerts.test.ts'],
  'alerts.temperatureC': ['server/tests/device-alerts.test.ts'],
  'alerts.sessionHours': ['server/tests/device-alerts.test.ts'],
};

const KEYS = Object.keys(SETTINGS) as SettingKey[];
const PACKAGES = path.resolve(import.meta.dirname, '..', '..');

describe('Rejestr ustawień farmy — każde ustawienie', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let testerToken: string;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  const login = async (login: string) =>
    JSON.parse((await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login, password: PASSWORD } })).body)
      .accessToken as string;

  beforeEach(async () => {
    await resetDatabase();
    await createUser({ email: 'admin@example.com', name: 'admin', password: PASSWORD }, { role: 'admin' });
    await createUser({ email: 'tester@example.com', name: 'tester', password: PASSWORD }, { role: 'tester' });
    adminToken = await login('admin@example.com');
    testerToken = await login('tester@example.com');
  });

  const read = async (token = testerToken) =>
    (await app.inject({ method: 'GET', url: '/api/v1/settings', headers: { authorization: `Bearer ${token}` } })).json();
  const write = (body: object, token = adminToken) =>
    app.inject({ method: 'PATCH', url: '/api/v1/settings', headers: { authorization: `Bearer ${token}` }, payload: body });

  it('każde ustawienie ma wartość domyślną widoczną dla każdego zalogowanego', async () => {
    const { settings } = await read();
    for (const key of KEYS) expect(settings[key], key).toEqual(SETTINGS[key].default);
  });

  it.each(KEYS)('%s: przyjmuje poprawne wartości (z granicami) i zapamiętuje je', async (key) => {
    for (const value of validSamples(SETTINGS[key] as Def)) {
      const res = await write({ [key]: value });
      expect(res.statusCode, `${key} = ${JSON.stringify(value)}`).toBe(200);
      expect((await read()).settings[key], key).toEqual(value);
    }
  });

  it.each(KEYS)('%s: odrzuca złe wartości i niczego nie zmienia', async (key) => {
    for (const value of invalidSamples(SETTINGS[key] as Def)) {
      const res = await write({ [key]: value });
      expect(res.statusCode, `${key} = ${JSON.stringify(value)}`).toBe(400);
      expect(res.json().code).toBe('invalid_settings');
    }
    expect((await read()).settings[key]).toEqual(SETTINGS[key].default);
  });

  it.each(KEYS)('%s: zwykły użytkownik nie zmieni', async (key) => {
    const [value] = validSamples(SETTINGS[key] as Def);
    expect((await write({ [key]: value }, testerToken)).statusCode).toBe(403);
    expect((await read()).settings[key]).toEqual(SETTINGS[key].default);
  });

  it('każde ustawienie ma wskazany test swojego skutku', () => {
    expect(Object.keys(EFFECT_TESTS).sort()).toEqual([...KEYS].sort());
    for (const key of KEYS) {
      expect(EFFECT_TESTS[key].length, key).toBeGreaterThan(0);
      for (const file of EFFECT_TESTS[key]) {
        const full = path.join(PACKAGES, file);
        expect(existsSync(full), `${key}: ${file} does not exist`).toBe(true);
        expect(readFileSync(full, 'utf8').includes(key), `${key}: ${file} never mentions it`).toBe(true);
      }
    }
  });
});
