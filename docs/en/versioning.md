# Versioning, deployment and rolling back to the previous version

**English** · [Polski](../pl/versioning.md)

Goal: every version of the farm can be named, deployed without downtime for
building and - when something goes wrong - rolled back to the previous one in a
few seconds, without data loss.

## Rules in brief

1. **One version for the whole farm** (semver), assigned by `ops/release.sh`,
   always with a **tag** `vX.Y.Z`. Only tags are deployed.
2. **A database backup before every migration** (`ops/backup-db.sh`), the last
   10 are kept.
3. **Every release is built alongside**, in its own directory; the farm runs from
   the `current` symlink. Rollback = repointing the symlink and restarting.
4. **"Add first, remove later" migrations** - older code must work on the newer
   database. `pnpm db:safe` (part of `pnpm check`) enforces this.
5. **The deployment checks health** and rolls back to the previous version by
   itself if the new one does not respond in time.
6. **The machine's service list is remembered** in the farm's state, not in an
   environment variable.

## Release

```bash
node ops/changelog.mjs draft   # a "## Unreleased" draft from the list of commits since the last tag
# rewrite the draft in English into a description of effects; git commit -am "docs: changelog"
./ops/release.sh minor         # or patch / major: bumps the version, dates the entry, commit, tag
git push && git push origin v0.6.0
```

The changelog is part of the release, not an addendum after it: `release.sh`
refuses as long as the "Unreleased" entry is not rewritten (the draft carries a
`REWRITE` marker). Entries in CHANGELOG.md are written in English. The tag carries
this entry as its description - `git show v0.6.0` tells what changed - and
`.github/workflows/release.yml` makes a GitHub Release from the pushed tag with
the same text. An older tag is described by hand:
Actions → Release → Run workflow → `v0.5.2`.

## Deployment

```bash
git fetch --tags
./ops/deploy.sh v0.5.0
```

What `ops/deploy.sh` does:

1. builds the tag in `~/Library/Application Support/mdf/releases/v0.5.0`
   (`git worktree`, its own `node_modules`) - **the farm keeps running during
   this time**;
2. makes a database backup (`backups/<date>-before-v0.5.0.sql.gz`);
3. applies migrations;
4. repoints `current` to the new release and restarts the farm (with the
   supervisor);
5. waits up to 150 s until the server reports `status: ok` **and the commit of
   the new release**, and all services respond on `/healthz`; otherwise it rolls
   back to the previous release and exits with an error;
6. records the result in `releases.log` and removes the oldest releases (the
   current, the previous and a few most recent are kept).

`ops/deploy.sh v0.5.0 --build-only` only builds and checks, without switching.

**The first deployment on a machine** - you have to state once which services
run here (afterward they are remembered in `uslugi`):

```bash
MDF_SERVICES="server provider provider-ios" ./ops/deploy.sh v0.5.0
```

`ops/install.sh` remains for the first install on a new machine (builds in
place). It also makes a database backup before migrations.

## Rollback

```bash
./ops/rollback.sh            # to the version from before the last deployment
./ops/rollback.sh v0.4.4     # to a specific built version
./ops/rollback.sh --list     # what is available
```

It takes a few seconds: the release is already built, only the symlink changes
and a restart follows. **The database stays unchanged** - thanks to rule 4 the
older code works on the newer schema. The script reports how many migrations are
newer than the target version.

### Restoring data (rarely)

Only when a migration corrupted data. You lose everything saved after the backup:

```bash
./ops/farm.sh stop
./ops/restore-db.sh "~/Library/Application Support/mdf/backups/<file>.sql.gz" --yes
./ops/rollback.sh v0.4.4     # or ./ops/farm.sh start prod
```

`restore-db.sh` refuses when the server is running, and first saves a backup of
the current state (`before-restore`).

## A farm without internet (offline bundle)

A farm machine with no internet (no npm registry, no GitHub) can't build a release
itself - `deploy.sh` runs `pnpm install`. The release then arrives as a prebuilt
**offline bundle** made on a machine with internet:

```bash
# on a machine with internet (same kind: a Mac with Apple Silicon)
./ops/bundle.sh v0.7.3 --devtools <WebView-revision>
# → dist-bundles/mdf-v0.7.3-offline-darwin-arm64.tar.gz (+ SHA-256)

# on the farm, no internet
./ops/deploy.sh --bundle mdf-v0.7.3-offline-darwin-arm64.tar.gz
```

The bundle is the release ready to run: the code with its git history (tags - for
`deploy`/`rollback`), installed `node_modules`, the built packages, and the Chrome
DevTools frontend for the "Full DevTools" button (the provider serves it from
disk). From there it's a normal deploy: database backup, migrations, switch,
health check and automatic fallback; `rollback.sh` works the same.

- **The architecture must match** - native modules (argon2, msgpackr) are built for
  the machine that made the bundle; `deploy.sh` refuses a bundle for another
  CPU/OS.
- **The iOS helpers** (Swift: fast preview, audio) are rebuilt on the spot by
  `deploy.sh` with the local `swiftc` - so a bundle made on a newer macOS deploys
  on an older one.
- **The WebView revision** for `--devtools` is in the provider log when DevTools
  opens (`DevTools target prepared … revision`) or in `chrome://version` on the
  phone (the hash after "@"). Without `--devtools` the bundle takes the frontends
  already in `packages/provider/vendor/devtools-frontend/`.

**First install / jumping from an old version without `deploy.sh`** (e.g. 0.4.x).
Not `./ops/install.sh` - it runs `pnpm install`. `FARM` is the farm directory:

```bash
FARM=~/mobiledevicefarm
cd "$FARM" && ./ops/farm.sh stop                       # with the old script; containers stay up
docker exec mdf-postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' > ~/mdf-backup.sql
cd .. && mv "$FARM" "$FARM-old"                        # set the old directory aside
tar -xzf mdf-<tag>-offline-darwin-arm64.tar.gz         # at the SAME path (.env holds absolute paths)
OLD="$FARM-old"
cp "$OLD/.env" "$OLD/docker-compose.yml" "$FARM/"      # docker-compose.yml: database and volume name
cp -Rp "$OLD/var" "$FARM/"                             # var/tls - HTTPS certificates
[ -d "$OLD/packages/provider/var" ] && cp -Rp "$OLD/packages/provider/var" "$FARM/packages/provider/"
[ -d "$OLD/packages/provider-ios/var" ] && cp -Rp "$OLD/packages/provider-ios/var" "$FARM/packages/provider-ios/"
[ -f "$OLD/packages/provider-ios/selfIdentity.plist" ] && cp "$OLD/packages/provider-ios/selfIdentity.plist" "$FARM/packages/provider-ios/"
cd "$FARM"
(cd packages/server && set -a && . ../../.env && set +a && ./node_modules/.bin/tsx src/db/migrate.ts)
for f in packages/provider-ios/native/*/build.sh; do bash "$f"; done   # only with iPhones
MDF_SERVICES="server provider" ./ops/farm.sh start prod                # + provider-ios if there are iPhones
```

- **Migrations are mandatory** - the server doesn't migrate on start (`install.sh`
  and `deploy.sh` do). Without them login fails with 500 (`Failed query … from
  "users"`): the code asks for columns the old database doesn't have.
- **`provider-ios` only with iPhones** - it needs go-ios (`ios` on `PATH`) and
  `WDA_TEAM` in `.env`. The service list is saved for later starts.
- **`Permission denied` on `~/Library/Application Support/mdf`** - the old farm was
  once started with `sudo`; `sudo chown -R "$USER":staff
  ~/Library/Application\ Support/mdf ~/Library/Logs/mdf`.

Back: stop the new one, swap the directories back, start the old one (migrations
only add columns - the old version ignores them).

## "Add first, remove later" migrations

Rolling back the code without rolling back the database works only when the
previous version can cope with the newer schema:

| change | how to do it |
|---|---|
| new table / column (nullable or with a default) / index | right away - safe |
| dropping a column or table | release N: the code stops using it; release N+1: a migration with `DROP` |
| renaming | add a new column, write to both, move the data; drop the old one in the next release |
| type change, `NOT NULL` | a new column + moving the data; tightening in the next release |

`pnpm db:safe` rejects a migration with `DROP TABLE/COLUMN`, `RENAME`, a type
change, `SET NOT NULL` or `DROP TYPE`, unless the file contains the line
`-- contract: <why this is safe now>` - a conscious confirmation that the
previous release does not use it.

## Where things live

```
~/Library/Application Support/mdf/
  current -> releases/v0.5.0   the running release (farm.sh starts from here)
  releases/<tag>/              built releases (.env and data - symlinks)
  data/provider-var/           session artifacts, shared across releases
  backups/                     database backups
  releases.log                 history of deployments and rollbacks
  uslugi, tryb, *.pid          supervisor state
```

The configuration (`.env`) stays in the main repo directory and is shared across
all releases. The variables `MDF_STATE_DIR` and `MDF_LOGS_DIR` serve only for
testing the scripts in a sandbox.
