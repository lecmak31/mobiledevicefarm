import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { db } from './client.js';

/**
 * One-time marking of an existing database as already migrated.
 *
 * The project used to maintain the schema via `drizzle-kit push`, so on deployed
 * databases the tables exist but drizzle has no record of them. Running `migrate`
 * directly would try to CREATE TABLE on existing tables and fail.
 *
 * This is a transitional operation, run ONCE per existing database, at the moment
 * of switching from `push` to migrations. Deliberately not part of `db:migrate`:
 * if it ran automatically, deploying new code with a pending migration onto an old
 * database would mark that migration as applied even though nobody ran it — and the
 * schema drift would be masked forever.
 */

/** This path works both with `tsx src/db/...` and with compiled `dist/db/...`. */
export const MIGRATIONS_FOLDER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../migrations'
);

const MIGRATIONS_SCHEMA = 'drizzle';
const MIGRATIONS_TABLE = '__drizzle_migrations';

/**
 * The table that tells us the application schema is already materialized.
 * `users` has existed since the first schema version and there is no scenario
 * where the rest of the tables exist but it doesn't.
 */
const SCHEMA_MARKER_TABLE = 'public.users';

/** Operator's consent to mark more than one migration at once. */
const ALLOW_MULTIPLE_ENV = 'MDF_BASELINE_ALLOW_MULTIPLE';

export type BaselineResult =
  | { action: 'skipped'; reason: 'already-tracked'; applied: number }
  | { action: 'skipped'; reason: 'empty-database' }
  | { action: 'baselined'; tags: string[] };

export class BaselineRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BaselineRefused';
  }
}

/**
 * Creates the tracking table exactly as drizzle itself would — otherwise
 * `migrate` would see a different structure and behave unpredictably.
 */
async function ensureMigrationsTable(): Promise<void> {
  await db.execute(
    sql`CREATE SCHEMA IF NOT EXISTS ${sql.identifier(MIGRATIONS_SCHEMA)}`
  );
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)} (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )
  `);
}

export async function baselineExistingDatabase(): Promise<BaselineResult> {
  await ensureMigrationsTable();

  const tracked = await db.execute<{ count: number }>(sql`
    SELECT count(*)::int AS count
    FROM ${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)}
  `);
  const alreadyApplied = Number(tracked[0]?.count ?? 0);

  if (alreadyApplied > 0) {
    return { action: 'skipped', reason: 'already-tracked', applied: alreadyApplied };
  }

  const marker = await db.execute<{ exists: string | null }>(
    sql`SELECT to_regclass(${SCHEMA_MARKER_TABLE})::text AS exists`
  );

  if (!marker[0]?.exists) {
    // Empty database — let `migrate` build everything from scratch as usual.
    return { action: 'skipped', reason: 'empty-database' };
  }

  const migrations = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });

  // With a single migration the case is unambiguous: a database with tables
  // corresponds to the baseline state. With more than one there is no way to tell
  // from the database alone which migration `push` reached — marking all of them
  // could silently skip changes. In that case a human must decide.
  if (migrations.length > 1 && !process.env[ALLOW_MULTIPLE_ENV]) {
    throw new BaselineRefused(
      [
        `The migrations folder has ${migrations.length} migrations, but the database has no record.`,
        '',
        'There is no way to tell which migration the current schema corresponds to, so',
        'marking all of them could permanently hide unapplied changes.',
        '',
        'If you are sure the database matches the LATEST migration, run again with:',
        `  ${ALLOW_MULTIPLE_ENV}=1 pnpm db:baseline`,
        '',
        'If not — rebuild the database from scratch with `pnpm db:migrate`.',
      ].join('\n')
    );
  }

  // We compute the hash and timestamp with drizzle's own function, to stay in sync
  // with what `migrate` will compute on the next run.
  const tags: string[] = [];
  for (const migration of migrations) {
    await db.execute(sql`
      INSERT INTO ${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)}
        ("hash", "created_at")
      VALUES (${migration.hash}, ${migration.folderMillis})
    `);
    tags.push(migration.hash.slice(0, 12));
  }

  return { action: 'baselined', tags };
}
