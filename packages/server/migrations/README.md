# Database migrations

The source of truth is `src/db/schema.ts`. The files in this directory are generated
from it and **committed** - they, not the schema, are what gets applied to the database.

## Day-to-day work

```bash
# 1. change src/db/schema.ts
# 2. generate a migration
pnpm db:generate
# 3. apply it locally
pnpm db:migrate
# 4. commit BOTH schema.ts AND the resulting files in migrations/
```

Generated files are not edited by hand once committed - the content hash
goes into the tracking table, so changing a file that has already been applied somewhere
makes databases diverge between environments.

## Commands

| command | what it does |
|---|---|
| `pnpm db:generate` | creates a migration from the difference between `schema.ts` and the latest migration |
| `pnpm db:migrate` | applies pending migrations (deployment step) |
| `pnpm db:drift` | checks whether `schema.ts` matches the migrations - **for CI** |
| `pnpm db:check` | checks the consistency of the migration files themselves |
| `pnpm db:baseline` | **one-off**, see below |

`db:push` was removed on purpose. It is convenient in development, but it bypasses migrations -
a database after `push` differs from a database built with migrations, and nobody notices.

## Existing databases from before migrations

Until March 2026 the project maintained the schema solely via `drizzle-kit push`.
On such databases the tables exist, but drizzle has no record of them -
`db:migrate` would try to run `CREATE TABLE` on existing tables and fail.

For each such database, **once**:

```bash
pnpm db:baseline   # marks current migrations as applied, does not touch data
pnpm db:migrate    # normal mode from now on
```

`db:baseline` is idempotent and cannot break anything on its own: on an already tracked
database and on an empty database it does nothing.

It is deliberately not part of `db:migrate`. If it ran automatically,
deploying code with a pending migration to an old database would mark that migration as
executed even though nobody had applied it - and the divergence would be masked
forever. For the same reason `db:baseline` **refuses** to run when there is more than
one migration and the database has no record at all; it then requires a deliberate
decision via `MDF_BASELINE_ALLOW_MULTIPLE=1`.

## Deployment

`db:migrate` is a separate step before the application starts, deliberately not part of
`buildApp()`. With several server instances, each would migrate in parallel.
A single explicit step can be logged and stopped when it fails.

## What keeps this from rotting

- `pnpm db:drift` - fails the build when someone changes `schema.ts` without generating
  a migration. **It should be in CI**; without it, after a few months the migrations
  stop matching the schema, while everything looks fine.
- `tests/migrations.test.ts` - builds an empty database using migrations only
  and checks tables, columns, foreign keys and the idempotency of a repeated run.
