import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { MIGRATIONS_FOLDER } from '../src/db/baseline.js';
import { env } from '../src/config/env.js';

/**
 * Migrations must rebuild the schema from scratch.
 *
 * For half a year the project maintained the database via `drizzle-kit push`,
 * i.e. without a reproducible path. This test builds an empty database using
 * migrations only and compares the result to what schema.ts describes — because
 * migrations that drift from the schema are worse than none: they look like the
 * source of truth but aren't.
 *
 * The test creates its own database alongside and drops it at the end, so it
 * doesn't touch development data.
 */

/** Tables whose existence we require — matching schema.ts. */
const EXPECTED_TABLES = [
  'access_tokens',
  'adb_keys',
  'app_settings',
  'audit_logs',
  'booking_series',
  'device_alerts',
  'device_bookings',
  'device_pools',
  'device_queue',
  'device_sessions',
  'devices',
  'password_reset_tokens',
  'session_artifacts',
  'session_feedback',
  'teams',
  'users',
];

const SCRATCH_DB = 'mdf_migrations_test';

function adminUrl(): string {
  const u = new URL(env.DATABASE_URL);
  u.pathname = '/postgres';
  return u.toString();
}

function scratchUrl(): string {
  const u = new URL(env.DATABASE_URL);
  u.pathname = `/${SCRATCH_DB}`;
  return u.toString();
}

describe('Database migrations', () => {
  let admin: ReturnType<typeof postgres>;
  let scratch: ReturnType<typeof postgres>;

  beforeAll(async () => {
    admin = postgres(adminUrl(), { max: 1, onnotice: () => {} });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`);
    await admin.unsafe(`CREATE DATABASE ${SCRATCH_DB}`);

    scratch = postgres(scratchUrl(), { max: 1, onnotice: () => {} });
    await migrate(drizzle(scratch), { migrationsFolder: MIGRATIONS_FOLDER });
  }, 60_000);

  afterAll(async () => {
    await scratch?.end();
    await admin?.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`);
    await admin?.end();
  }, 30_000);

  it('builds the full set of tables on an empty database', async () => {
    const rows = await scratch<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' ORDER BY table_name
    `;
    expect(rows.map((r) => r.table_name)).toEqual(EXPECTED_TABLES);
  });

  it('recreates columns added by later schema changes', async () => {
    // Regression guard in case someone adds a column to schema.ts without
    // generating a migration — a fresh deployment would then get a different
    // database than existing ones, and the difference would only surface in
    // production.
    const cols = await scratch<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'users'
    `;
    const names = cols.map((c) => c.column_name);
    expect(names).toContain('must_change_password');
    expect(names).toContain('team_id');
  });

  it('records applied migrations in the tracking table', async () => {
    const rows = await scratch<{ hash: string; created_at: string }[]>`
      SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at
    `;
    const onDisk = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });

    expect(rows).toHaveLength(onDisk.length);
    expect(rows.map((r) => r.hash)).toEqual(onDisk.map((m) => m.hash));
  });

  it('a second run changes nothing', async () => {
    // A deployment may run the migrations again — it has to be safe.
    await migrate(drizzle(scratch), { migrationsFolder: MIGRATIONS_FOLDER });

    const [{ count }] = await scratch<{ count: number }[]>`
      SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations
    `;
    expect(Number(count)).toBe(
      readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER }).length
    );
  });

  it('foreign keys are recreated', async () => {
    const rows = await scratch<{ constraint_name: string }[]>`
      SELECT constraint_name FROM information_schema.table_constraints
      WHERE table_schema = 'public' AND constraint_type = 'FOREIGN KEY'
    `;
    // The cleanup order in tests relies on these dependencies — if the
    // migrations didn't create them, resetDatabase() would silently lose them.
    expect(rows.length).toBeGreaterThanOrEqual(10);
    expect(rows.map((r) => r.constraint_name)).toContain(
      'device_bookings_device_id_devices_id_fk'
    );
  });
});
