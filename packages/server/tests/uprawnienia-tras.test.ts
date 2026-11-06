import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { ROLE_PERMISSIONS } from '@mdf/shared';

/**
 * Permission names used in routes must exist in the role map.
 *
 * A typo or a name invented on the spot causes no error: the check simply lets
 * nobody through except the super-admin, who has `*`. So the route looks like
 * it works until an ordinary admin tries it. That's what happened with
 * `settings:edit` on the alerts refresh.
 */
const ROUTES_DIR = path.resolve(__dirname, '../src/routes');

const known = new Set(
  Object.values(ROLE_PERMISSIONS).flat().filter((p) => p !== '*')
);

describe('Uprawnienia w trasach', () => {
  it('każde użyte uprawnienie istnieje w mapie ról', () => {
    const unknown: string[] = [];

    for (const file of readdirSync(ROUTES_DIR).filter((f) => f.endsWith('.ts'))) {
      const content = readFileSync(path.join(ROUTES_DIR, file), 'utf8');
      for (const m of content.matchAll(/requirePermission\(\s*'([^']+)'/g)) {
        if (!known.has(m[1])) unknown.push(`${file}: ${m[1]}`);
      }
    }

    expect(
      unknown,
      `uprawnienia nieznane mapie ról (trasa będzie działać tylko dla super-admina): ${unknown.join(', ')}`
    ).toEqual([]);
  });
});
