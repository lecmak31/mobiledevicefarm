import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { db, closeDatabase } from './client.js';
import { MIGRATIONS_FOLDER } from './baseline.js';

/**
 * Runs the migrations. This is a deployment command — a single step before the
 * app starts, deliberately separate from starting the server itself.
 *
 * Migrations don't run on `buildApp()`, because with several server instances each
 * would try to migrate in parallel. One explicit step is predictable, loggable,
 * and can be stopped when it fails.
 */
export async function runMigrations(): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}

const isDirectRun =
  process.argv[1] &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;

if (isDirectRun) {
  try {
    await runMigrations();
    console.log('Migrations applied.');
    process.exitCode = 0;
  } catch (err) {
    console.error('Migrations failed:', err);
    process.exitCode = 1;
  } finally {
    await closeDatabase();
  }
}
