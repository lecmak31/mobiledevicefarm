#!/bin/bash
#
# Switch the farm back to an earlier release — see docs/en/versioning.md.
#
# Seconds, not minutes: the release is already built, so this only moves the
# `current` link and restarts. The database is NOT touched — migrations are kept
# backward-compatible (`pnpm db:safe`), so older code runs on the newer schema.
# Restoring data is a separate, deliberate step: ops/restore-db.sh.
#
# Usage: ops/rollback.sh             back to the release that ran before the current one
#        ops/rollback.sh <tag>       to a specific built release
#        ops/rollback.sh --list      what's available
#
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/release-lib.sh"

NOW="$(current_target)"

if [ "${1:-}" = "--list" ]; then
  echo "running: $(basename "$NOW")"
  for d in "$RELEASES"/*/; do
    [ -f "$d.built" ] && echo "  $(basename "$d")  $(release_commit "${d%/}")"
  done
  echo "history: tail $RELEASE_LOG"
  exit 0
fi

if [ -n "${1:-}" ]; then
  TARGET="$RELEASES/$1"
else
  # The release the last successful deploy came from.
  FROM="$(grep -E ' ok \(from ' "$RELEASE_LOG" 2>/dev/null | tail -1 | sed -E 's/.* ok \(from ([^,]+),.*/\1/')"
  [ -z "$FROM" ] && { echo "No deploy history — name a release: $0 --list"; exit 1; }
  if [ -d "$RELEASES/$FROM" ]; then TARGET="$RELEASES/$FROM"; else TARGET="$MAIN"; fi
fi

if [ "$TARGET" != "$MAIN" ] && [ ! -f "$TARGET/.built" ]; then
  echo "$(basename "$TARGET") is not a built release. Available: $0 --list"
  exit 1
fi
if [ "$TARGET" = "$NOW" ]; then
  echo "$(basename "$TARGET") is already running."
  exit 0
fi

# Information only: newer migrations stay applied, which is safe by rule.
count_migrations() { grep -c '"tag"' "$1/packages/server/migrations/meta/_journal.json" 2>/dev/null || echo 0; }
NEWER=$(( $(count_migrations "$NOW") - $(count_migrations "$TARGET") ))
if [ "$NEWER" -gt 0 ]; then
  echo "Note: the database keeps $NEWER migration(s) newer than $(basename "$TARGET") (safe by the db:safe rule)."
  echo "      Only if data needs restoring: ./ops/farm.sh stop && ops/restore-db.sh <dump from $STATE/backups> --yes"
fi

say "Rolling back $(basename "$NOW") → $(basename "$TARGET")"
switch_to "$TARGET"
if wait_healthy "$TARGET"; then
  record "rollback $(basename "$NOW") → $(basename "$TARGET") ok"
  say "Done: $(basename "$TARGET") is running."
else
  record "rollback $(basename "$NOW") → $(basename "$TARGET") UNHEALTHY"
  echo "The rolled-back release is not healthy — check ./ops/farm.sh status and logs."
  exit 1
fi
