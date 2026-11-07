import { describe, it, expect } from 'vitest';
// @ts-expect-error plain .mjs script without type declarations
import { findUnsafeStatements } from '../scripts/check-migrations.mjs';

/**
 * Rollback switches code back without touching the database, so a migration must
 * not break the previous release (expand, then contract — docs/wersjonowanie.md).
 */
describe('Migracje bezpieczne dla powrotu do poprzedniej wersji', () => {
  it('przepuszcza dodawanie tabel, kolumn i indeksów', () => {
    const sql = [
      'CREATE TABLE "x" ("id" uuid PRIMARY KEY);',
      '--> statement-breakpoint',
      'ALTER TABLE "devices" ADD COLUMN "platform" varchar(20);',
      '--> statement-breakpoint',
      'CREATE INDEX "idx" ON "devices" ("serial");',
      '--> statement-breakpoint',
      'DROP INDEX "old_idx";',
    ].join('\n');
    expect(findUnsafeStatements(sql)).toEqual([]);
  });

  it.each([
    ['DROP TABLE "legacy";', 'drops a table'],
    ['ALTER TABLE "users" DROP COLUMN "nick";', 'drops a column'],
    ['ALTER TABLE "users" RENAME COLUMN "nick" TO "name";', 'renames a table or column'],
    ['ALTER TABLE "devices" ALTER COLUMN "status" SET DATA TYPE text;', 'changes a column type'],
    ['ALTER TABLE "devices" ALTER COLUMN "platform" SET NOT NULL;', 'makes a column NOT NULL (old code may still insert NULL)'],
  ])('zatrzymuje: %s', (sql, why) => {
    expect(findUnsafeStatements(sql).map((p: { why: string }) => p.why)).toContain(why);
  });

  it('przepuszcza zmianę oznaczoną jako krok „contract”', () => {
    const sql = '-- contract: nick unused since v0.6.0\nALTER TABLE "users" DROP COLUMN "nick";';
    expect(findUnsafeStatements(sql)).toEqual([]);
  });
});
