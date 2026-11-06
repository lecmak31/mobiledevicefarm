import { baselineExistingDatabase, BaselineRefused } from './baseline.js';
import { closeDatabase } from './client.js';

/**
 * Entry point for `pnpm db:baseline`. One-time operation to switch from `push`
 * to migrations — see baseline.ts.
 */
try {
  const result = await baselineExistingDatabase();

  switch (result.action) {
    case 'baselined':
      console.log(
        `Marked ${result.tags.length} migrations as applied: ${result.tags.join(', ')}.`
      );
      console.log('The database is now tracked by migrations — run `pnpm db:migrate`.');
      break;
    case 'skipped':
      console.log(
        result.reason === 'already-tracked'
          ? `Nothing to do: the database already has ${result.applied} applied migrations.`
          : 'Nothing to do: the database is empty — use `pnpm db:migrate`.'
      );
      break;
  }
  process.exitCode = 0;
} catch (err) {
  if (err instanceof BaselineRefused) {
    console.error(err.message);
  } else {
    console.error('Database baselining failed:', err);
  }
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
