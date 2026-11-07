#!/bin/bash
#
# Deploy a tagged release — see docs/wersjonowanie.md.
#
# Unlike ops/install.sh (first setup, builds in place), this builds the tag in its
# own directory while the farm keeps running, backs up the database, migrates,
# switches the `current` link and restarts. If the farm isn't healthy on the new
# commit in time, it switches straight back. Rolling back later: ops/rollback.sh.
#
# Usage: ops/deploy.sh <tag>          e.g. ops/deploy.sh v0.5.0
#        ops/deploy.sh <tag> --build-only   build and check, don't switch
#
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/release-lib.sh"

TAG="${1:-}"
MODE_ARG="${2:-}"
if [ -z "$TAG" ]; then
  echo "Usage: $0 <tag> [--build-only]"
  echo "Tags: $(git -C "$MAIN" tag --sort=-v:refname | head -5 | tr '\n' ' ')"
  exit 1
fi
# Only tags: a branch or a commit hash would give a release nobody can name later.
if ! git -C "$MAIN" rev-parse -q --verify "refs/tags/$TAG^{commit}" >/dev/null; then
  echo "No tag $TAG. Make one with ops/release.sh {patch|minor|major}."
  exit 1
fi

# farm.sh remembers the service list in $STATE/uslugi. Without it a restart falls
# back to "server provider" and silently leaves provider-ios on the old code.
if [ ! -s "$STATE/uslugi" ] && [ -z "${MDF_SERVICES:-}" ]; then
  echo "This farm has no saved service list yet. Say once which services run here, e.g.:"
  echo "  MDF_SERVICES=\"server provider provider-ios\" $0 $TAG"
  exit 1
fi

REL="$RELEASES/$TAG"
PREV="$(current_target)"
if [ "$PREV" = "$REL" ]; then
  echo "$TAG is already running."
  exit 0
fi

if [ ! -f "$REL/.built" ]; then
  say "Building $TAG in $REL (the farm keeps running)"
  [ -d "$REL" ] && git -C "$MAIN" worktree remove --force "$REL" 2>/dev/null || rm -rf "$REL"
  git -C "$MAIN" worktree prune
  git -C "$MAIN" worktree add --detach "$REL" "$TAG" >/dev/null
  # Config and runtime data are shared by every release; only code is per release.
  ln -s "$MAIN/.env" "$REL/.env"
  mkdir -p "$DATA/provider-var"
  rm -rf "$REL/packages/provider/var"
  ln -s "$DATA/provider-var" "$REL/packages/provider/var"
  # --force: a turbo cache hit would replay build-info.json from an earlier build,
  # so /healthz would report the wrong commit for this release.
  (cd "$REL" && pnpm install --frozen-lockfile && pnpm build --force)
  touch "$REL/.built"
fi
echo "  $TAG → commit $(release_commit "$REL")"

[ "$MODE_ARG" = "--build-only" ] && { echo "Built; not switching (--build-only)."; exit 0; }

say "Database backup"
BACKUP="$("$MAIN/ops/backup-db.sh" "before-$TAG")"
echo "  $BACKUP"

say "Database migrations"
(cd "$REL" && pnpm --filter @mdf/server db:migrate)

# First switch to releases: artifacts written by the in-place farm move to shared data.
if [ "$PREV" = "$MAIN" ] && [ -d "$MAIN/packages/provider/var" ] && [ ! -L "$MAIN/packages/provider/var" ]; then
  cp -Rn "$MAIN/packages/provider/var/." "$DATA/provider-var/" 2>/dev/null || true
fi

say "Switching to $TAG and restarting"
switch_to "$REL"

say "Health check (up to ${HEALTH_TIMEOUT}s)"
if ! wait_healthy "$REL"; then
  say "Deploy failed — switching back to $(basename "$PREV")"
  switch_to "$PREV"
  record "deploy $TAG FAILED → back to $(basename "$PREV") (backup $BACKUP)"
  wait_healthy "$PREV" || echo "WARNING: the previous release is not healthy either — check ./ops/farm.sh status"
  exit 1
fi
record "deploy $TAG $(release_commit "$REL") ok (from $(basename "$PREV"), backup $BACKUP)"

# Keep the running release, the one before it, and the newest few others.
ls -1t "$RELEASES" | while read -r name; do
  dir="$RELEASES/$name"
  [ "$dir" = "$REL" ] || [ "$dir" = "$PREV" ] && continue
  echo "$dir"
done | tail -n +"$KEEP_RELEASES" | while read -r old; do
  git -C "$MAIN" worktree remove --force "$old" 2>/dev/null || rm -rf "$old"
done

say "Done: $TAG is running. Back: ops/rollback.sh"
