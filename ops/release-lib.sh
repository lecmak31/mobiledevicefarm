#!/bin/bash
#
# Shared by ops/deploy.sh and ops/rollback.sh - see docs/en/versioning.md.
#
# Layout under $STATE (the farm's state dir):
#   releases/<tag>/   one built checkout per release (git worktree, own node_modules)
#   current           symlink to the running release - farm.sh runs from it
#   data/             runtime data that must survive a switch (provider artifacts)
#   backups/          database dumps taken before each migration
#   releases.log      one line per deploy/rollback: what ran when, and the outcome
#
# Sourced, not executed.

STATE="${MDF_STATE_DIR:-$HOME/Library/Application Support/mdf}"
RELEASES="$STATE/releases"
CURRENT="$STATE/current"
DATA="$STATE/data"
RELEASE_LOG="$STATE/releases.log"
KEEP_RELEASES="${MDF_KEEP_RELEASES:-5}"
HEALTH_TIMEOUT="${MDF_DEPLOY_TIMEOUT:-150}"

# The main checkout (holds .git and .env), even when called from a release dir.
# A release unpacked from an offline bundle has no .git of its own; then the
# main checkout is wherever `current` lives under, i.e. the ops dir's parent.
OPS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
if COMMON="$(git -C "$OPS_DIR" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"; then
  MAIN="$(cd "$COMMON/.." && pwd -P)"
else
  MAIN="$(cd "$OPS_DIR/.." && pwd -P)"
fi

# The server's port, for the health check - a farm isn't always on 28001.
API_PORT="$(grep -E '^PORT=' "$MAIN/.env" 2>/dev/null | tail -1 | cut -d= -f2 | tr -d ' "'"'"'')"
API_PORT="${API_PORT:-28001}"

mkdir -p "$RELEASES" "$DATA"

say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
record() { echo "$(date '+%Y-%m-%d %H:%M:%S')  $*" >> "$RELEASE_LOG"; }

# Where `current` points; for a farm not yet on releases: the main checkout itself.
current_target() {
  if [ -L "$CURRENT" ]; then (cd "$CURRENT" && pwd -P); else echo "$MAIN"; fi
}

release_commit() {
  node -p "require('$1/packages/server/dist/build-info.json').commit" 2>/dev/null || echo unknown
}

# Point `current` at a release (or the main checkout) and restart the farm from it.
switch_to() {
  local target="$1"
  if [ "$target" = "$MAIN" ]; then
    rm -f "$CURRENT"   # back to running straight from the checkout
  else
    ln -sfn "$target" "$CURRENT"
  fi
  # A full stop/start also reloads the supervisor, which runs from its own release.
  "$target/ops/farm.sh" stop >/dev/null
  "$target/ops/farm.sh" start prod
}

# Healthy = every service answers AND the server reports the expected commit.
wait_healthy() {
  local target="$1" expected deadline body
  expected="$(release_commit "$target")"
  deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    body="$(curl -sk --max-time 5 "https://localhost:$API_PORT/healthz" 2>/dev/null \
      || curl -s --max-time 5 "http://localhost:$API_PORT/healthz" 2>/dev/null || true)"
    if echo "$body" | grep -q '"status":"ok"' \
      && echo "$body" | grep -q "\"commit\":\"$expected\"" \
      && "$target/ops/farm.sh" health >/dev/null 2>&1; then
      return 0
    fi
    sleep 3
  done
  echo "not healthy after ${HEALTH_TIMEOUT}s (expected commit $expected):"
  "$target/ops/farm.sh" health || true
  return 1
}
