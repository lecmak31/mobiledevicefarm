import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword } from '../src/services/auth.service.js';

/**
 * Backward compatibility of password hashing.
 *
 * argon2 hashes sit in the database and must survive every library update. A
 * change that stops them from verifying logs everyone out at once — and it
 * shows up neither in the types nor the build, only at the first login in
 * production.
 *
 * The hash below was generated with argon2 0.44.0 using hashPassword()'s
 * parameters. If this test fails after a version bump, it means the update
 * invalidates existing hashes and requires a migration, not just a bump in
 * package.json.
 */
const KNOWN_PASSWORD = 'ZnaneHasloDoTestuZgodnosci2026';

/**
 * Hashes of the same password from both library versions.
 *
 * argon2 0.45 changed the parameter order in the PHC string (m,t,p → m,p,t)
 * with no mention in the release notes. Verified empirically both ways: 0.44
 * verifies 0.45 hashes and vice versa, so the order is cosmetic and a version
 * rollback logs nobody out.
 *
 * We keep both variants so the next update is checked against both formats
 * present in the database.
 */
const LEGACY_HASHES: [label: string, hash: string][] = [
  [
    'argon2 0.44 (m,t,p)',
    '$argon2id$v=19$m=65536,t=3,p=4$+Uc5u9K7BLw9z6GZj4haDQ$kRWgbYjdWi//PJ4RycqZLVsUwvfSQDlsLXbwLngq4xg',
  ],
  [
    'argon2 0.45 (m,p,t)',
    '$argon2id$v=19$m=65536,p=4,t=3$h9n/urnNfhTo8Sa4G+yEgQ$Yq5ltjGxmzJaAiUDKYSamUAsPQF2Jk2lnOOjYEjJ3E8',
  ],
];

describe('Password hashing - backward compatibility', () => {
  it.each(LEGACY_HASHES)('verifies a hash from %s', async (_label, hash) => {
    expect(await verifyPassword(hash, KNOWN_PASSWORD)).toBe(true);
  });

  it.each(LEGACY_HASHES)('rejects a wrong password for a hash from %s', async (_label, hash) => {
    expect(await verifyPassword(hash, 'zupelnie-inne')).toBe(false);
  });

  it('still produces argon2id hashes with the given parameters', async () => {
    const hash = await hashPassword(KNOWN_PASSWORD);
    const [, algo, version, params] = hash.split('$');

    // We check meaning, not spelling: the parameter order in the PHC string is
    // a library implementation detail and has already changed once.
    expect(algo).toBe('argon2id');
    expect(version).toBe('v=19');
    expect(params.split(',').sort()).toEqual(['m=65536', 'p=4', 't=3']);
  });

  it('verifies its own fresh hash', async () => {
    const hash = await hashPassword(KNOWN_PASSWORD);
    expect(await verifyPassword(hash, KNOWN_PASSWORD)).toBe(true);
    expect(await verifyPassword(hash, KNOWN_PASSWORD + 'x')).toBe(false);
  });

  it('gives different hashes for the same password (salt)', async () => {
    const [a, b] = await Promise.all([
      hashPassword(KNOWN_PASSWORD),
      hashPassword(KNOWN_PASSWORD),
    ]);
    expect(a).not.toBe(b);
  });
});
