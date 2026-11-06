import { defineConfig } from 'vitest/config';
import { config as loadDotenv } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Config from the monorepo root - vitest starts in the package dir, so without
// this DATABASE_URL would not be visible and the test DB would be created next to
// the default one, not the one the developer actually uses.
loadDotenv({
  path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env'),
});

/**
 * Test DB: the dev database name with a `_test` suffix.
 *
 * Tests clear tables between cases, so they MUST have their own DB.
 * While they shared it with development, `pnpm test` wiped the local admin
 * account and registered devices.
 */
function testDatabaseUrl(): string {
  const url = new URL(
    process.env.DATABASE_URL ??
      'postgresql://mdf:mdf_secret@localhost:5433/mobiledevicefarm'
  );
  const devName = url.pathname.replace(/^\//, '') || 'mobiledevicefarm';
  url.pathname = `/${devName}_test`;
  return url.toString();
}

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    fileParallelism: false,
    globalSetup: ['./tests/global-setup.ts'],
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: testDatabaseUrl(),
      // The admin seed must not run in tests; the ones that need it pass
      // the password explicitly.
      ADMIN_PASSWORD: '',
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/db/migrations/**'],
    },
  },
});
