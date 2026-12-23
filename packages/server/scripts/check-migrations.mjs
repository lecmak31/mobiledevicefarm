#!/usr/bin/env node
/**
 * Guards rollback: every migration must be safe for the PREVIOUS release's code.
 *
 * ops/rollback.sh switches code back without touching the database, which only
 * works if an older release can run on a newer schema. Adding tables, columns and
 * indexes keeps that true; dropping or renaming something, or changing a column's
 * type, breaks the old code. Such a change goes in a later release than the one
 * that stopped using the thing ("expand, then contract" — docs/en/versioning.md),
 * and its file must say so with a `-- contract: <why it is safe now>` line.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RULES = [
  [/\bDROP\s+TABLE\b/i, 'drops a table'],
  [/\bDROP\s+COLUMN\b/i, 'drops a column'],
  [/\bRENAME\s+(COLUMN\b|TO\b)/i, 'renames a table or column'],
  [/\bALTER\s+COLUMN\s+"?[\w]+"?\s+(SET\s+DATA\s+)?TYPE\b/i, 'changes a column type'],
  [/\bALTER\s+COLUMN\s+"?[\w]+"?\s+SET\s+NOT\s+NULL\b/i, 'makes a column NOT NULL (old code may still insert NULL)'],
  [/\bDROP\s+TYPE\b/i, 'drops a type'],
];

/** Problems in one migration's SQL; empty when safe or explicitly marked as a contract step. */
export function findUnsafeStatements(sql) {
  if (/^\s*--\s*contract:\s*\S/im.test(sql)) return [];
  return sql
    .split(/-->\s*statement-breakpoint|;\s*\n/)
    .map((stmt) => stmt.trim())
    .flatMap((stmt) =>
      RULES.filter(([re]) => re.test(stmt)).map(([, why]) => ({ why, stmt: stmt.slice(0, 120) }))
    );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
  const problems = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .flatMap((f) => findUnsafeStatements(readFileSync(path.join(dir, f), 'utf8')).map((p) => ({ f, ...p })));

  if (problems.length) {
    console.error('Migrations unsafe for rollback (old code would break on the new schema):');
    for (const p of problems) console.error(`  ${p.f}: ${p.why}\n    ${p.stmt}`);
    console.error('\nSplit it: stop using the thing in one release, drop it in a later one, and mark that');
    console.error('file with "-- contract: <why it is safe now>". See docs/en/versioning.md.');
    process.exit(1);
  }
  console.log('Migrations: all safe for rolling code back.');
}
