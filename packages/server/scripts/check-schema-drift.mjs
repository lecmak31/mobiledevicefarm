#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync, cpSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Fails the build when schema.ts and the migrations drift apart.
 *
 * Migrations that don't match the schema are worse than none: they look like the
 * source of truth, yet a fresh deployment gets a different database than existing
 * ones. Drift happens one way — someone edits schema.ts and doesn't run
 * `db:generate`.
 *
 * Two traps this script is hardened against, because both have already fooled it:
 *
 * 1. drizzle-kit resolves --out relative to cwd and prepends "./", so an absolute
 *    path yields ".//tmp/..." and ENOENT. The working directory must sit inside
 *    the package and be given relatively.
 * 2. drizzle-kit exits with code 0 even when it dumps a stack trace. So we report
 *    success ONLY after seeing its own "No schema changes" message — no proof is
 *    a failure, not a success.
 */

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const realMigrations = path.join(serverDir, 'migrations');

// Working directory inside the package — a drizzle-kit requirement (see trap 1).
const SCRATCH_REL = './.drift-check';
const scratchAbs = path.join(serverDir, '.drift-check');

const sqlFiles = (dir) => readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const before = sqlFiles(realMigrations);

function fail(lines) {
  console.error(lines.join('\n'));
  process.exit(1);
}

try {
  rmSync(scratchAbs, { recursive: true, force: true });
  mkdirSync(scratchAbs, { recursive: true });
  cpSync(realMigrations, scratchAbs, { recursive: true });

  let output = '';
  try {
    output = execFileSync(
      path.join(serverDir, 'node_modules/.bin/drizzle-kit'),
      ['generate', '--schema', './src/db/schema.ts', '--dialect', 'postgresql', '--out', SCRATCH_REL],
      { cwd: serverDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
  } catch (err) {
    output = `${err.stdout ?? ''}${err.stderr ?? ''}`;
  }

  const added = sqlFiles(scratchAbs).filter((f) => !before.includes(f));

  if (added.length > 0) {
    fail([
      'ERROR: schema.ts has drifted from the migrations.',
      '',
      'drizzle-kit would generate a new migration:',
      ...added.map((f) => `  ${f}`),
      '',
      'Run `pnpm db:generate` and commit the resulting files.',
    ]);
  }

  // No new file isn't enough — drizzle-kit may have crashed (trap 2).
  if (!output.includes('No schema changes')) {
    fail([
      'ERROR: could not verify the schema matches the migrations.',
      'drizzle-kit did not confirm no changes. Full output:',
      '',
      output.trim() || '(no output)',
    ]);
  }

  console.log(`schema.ts matches the migrations (${before.length} migrations).`);
} finally {
  rmSync(scratchAbs, { recursive: true, force: true });
}
