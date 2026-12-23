#!/bin/bash
#
# Restore the database from an ops/backup-db.sh dump.
#
# Rarely needed: thanks to expand-then-contract migrations (docs/en/versioning.md)
# an older release runs on a newer schema, so ops/rollback.sh does NOT restore the
# database. This is for a migration that damaged data. Everything written after the
# dump is lost — hence the explicit --yes and a safety dump of the current state.
#
# Usage: ./ops/farm.sh stop && ops/restore-db.sh <file.sql.gz> --yes
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
CONTAINER="${MDF_PG_CONTAINER:-mdf-postgres}"
FILE="${1:-}"

if [ -z "$FILE" ] || [ ! -f "$FILE" ] || [ "${2:-}" != "--yes" ]; then
  echo "Usage: ops/restore-db.sh <file.sql.gz> --yes"
  echo "Overwrites the database with the dump; data written since then is lost."
  exit 1
fi
gzip -t "$FILE"

# A running server would keep writing into tables being replaced.
if lsof -nP -iTCP:28001 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "The server is running (port 28001) — stop the farm first: ./ops/farm.sh stop"
  exit 1
fi

SAFETY="$("$REPO/ops/backup-db.sh" before-restore)"
echo "current state saved: $SAFETY"

gzip -dc "$FILE" | docker exec -i "$CONTAINER" sh -c \
  'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null
echo "restored from $FILE — start the farm: ./ops/farm.sh start prod"
