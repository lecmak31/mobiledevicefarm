#!/bin/bash
#
# Database backup — taken by ops/deploy.sh before every migration.
#
# Migrations only go forward (drizzle has no "down"), so the dump is the one way
# back from a migration that went wrong. It's a plain SQL dump with DROP ... IF
# EXISTS, so ops/restore-db.sh can replay it onto the live database as is.
#
# Usage: ops/backup-db.sh [label]   → prints the path of the new dump
#
set -euo pipefail

STATE="${MDF_STATE_DIR:-$HOME/Library/Application Support/mdf}"
BACKUPS="$STATE/backups"
CONTAINER="${MDF_PG_CONTAINER:-mdf-postgres}"
KEEP="${MDF_BACKUP_KEEP:-10}"
LABEL="$(printf '%s' "${1:-manual}" | tr -c 'A-Za-z0-9._-' '_')"

mkdir -p "$BACKUPS"
FILE="$BACKUPS/$(date '+%Y%m%d-%H%M%S')-$LABEL.sql.gz"

# Credentials come from the container's own environment — nothing to copy here.
docker exec "$CONTAINER" sh -c \
  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' \
  | gzip > "$FILE.partial"

# An empty or truncated file is worse than none: it looks like a safety net.
gzip -t "$FILE.partial"
if [ "$(gzip -dc "$FILE.partial" | head -c 4096 | wc -c)" -lt 100 ]; then
  rm -f "$FILE.partial"
  echo "backup-db: dump is empty — refusing to treat it as a backup" >&2
  exit 1
fi
mv "$FILE.partial" "$FILE"

# Keep the newest $KEEP dumps.
ls -1t "$BACKUPS"/*.sql.gz 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
  rm -f "$old"
done

echo "$FILE"
