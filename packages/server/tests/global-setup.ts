import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Creates a separate database for the test run and builds it with migrations.
 *
 * Tests clear tables between cases (resetDatabase). As long as they shared the
 * database with development, `pnpm test` wiped the local admin account and the
 * registered devices — twice in one day, each time ending in "Login failed" and
 * manual state recovery.
 *
 * The test database name is derived from the dev database name with a `_test`
 * suffix, so it's distinguishable at a glance.
 */

const MIGRATIONS_FOLDER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../migrations'
);

function baseUrl(): string {
  return (
    process.env.DATABASE_URL ??
    'postgresql://mdf:mdf_secret@localhost:5433/mobiledevicefarm'
  );
}

export function testDatabaseUrl(): string {
  const url = new URL(baseUrl());
  const devName = url.pathname.replace(/^\//, '') || 'mobiledevicefarm';
  url.pathname = `/${devName}_test`;
  return url.toString();
}

export async function setup(): Promise<void> {
  const url = new URL(testDatabaseUrl());
  const dbName = url.pathname.replace(/^\//, '');

  const adminUrl = new URL(url.toString());
  adminUrl.pathname = '/postgres';

  const admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} });
  try {
    const [existing] = await admin`
      SELECT 1 AS ok FROM pg_database WHERE datname = ${dbName}
    `;
    if (!existing) {
      await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    }
  } finally {
    await admin.end();
  }

  // Migrations instead of push: the test database should be built the same way
  // as production — otherwise tests would pass on a schema nobody ever deploys.
  const sql = postgres(url.toString(), { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await sql.end();
  }
}
