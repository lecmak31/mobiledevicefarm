#!/bin/bash
#
# Deploy a tagged release - see docs/en/versioning.md.
#
# Unlike ops/install.sh (first setup, builds in place), this builds the tag in its
# own directory while the farm keeps running, backs up the database, migrates,
# switches the `current` link and restarts. If the farm isn't healthy on the new
# commit in time, it switches straight back. Rolling back later: ops/rollback.sh.
#
# Usage: ops/deploy.sh <tag>          e.g. ops/deploy.sh v0.5.0
#        ops/deploy.sh <tag> --build-only   build and check, don't switch
#        ops/deploy.sh --bundle <file.tar.gz> [--build-only]
#            a farm without internet: the release comes prebuilt from
#            ops/bundle.sh instead of being built here (pnpm needs the registry)
#
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/release-lib.sh"

BUNDLE=""
if [ "${1:-}" = "--bundle" ]; then
  BUNDLE="${2:-}"
  MODE_ARG="${3:-}"
  [ -f "$BUNDLE" ] || { echo "Usage: $0 --bundle <file.tar.gz> [--build-only]"; exit 1; }
  BUNDLE="$(cd "$(dirname "$BUNDLE")" && pwd -P)/$(basename "$BUNDLE")"
  META="$(tar -xzOf "$BUNDLE" mobiledevicefarm/BUNDLE 2>/dev/null)" \
    || { echo "$BUNDLE is not an offline bundle (no BUNDLE file) - make one with ops/bundle.sh"; exit 1; }
  TAG="$(echo "$META" | sed -n 's/^tag=//p')"
  BARCH="$(echo "$META" | sed -n 's/^arch=//p')"
  HERE="$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m)"
  # Native modules (argon2, msgpackr…) are built for the bundling machine.
  [ "$BARCH" = "$HERE" ] || { echo "Bundle is for $BARCH, this machine is $HERE."; exit 1; }
else
  TAG="${1:-}"
  MODE_ARG="${2:-}"
  if [ -z "$TAG" ]; then
    echo "Usage: $0 <tag> [--build-only]   |   $0 --bundle <file.tar.gz> [--build-only]"
    echo "Tags: $(git -C "$MAIN" tag --sort=-v:refname | head -5 | tr '\n' ' ')"
    exit 1
  fi
  # Only tags: a branch or a commit hash would give a release nobody can name later.
  if ! git -C "$MAIN" rev-parse -q --verify "refs/tags/$TAG^{commit}" >/dev/null; then
    echo "No tag $TAG. Make one with ops/release.sh {patch|minor|major}."
    exit 1
  fi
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
  [ -d "$REL" ] && git -C "$MAIN" worktree remove --force "$REL" 2>/dev/null || rm -rf "$REL"
  git -C "$MAIN" worktree prune 2>/dev/null || true
  if [ -n "$BUNDLE" ]; then
    say "Unpacking $TAG from $(basename "$BUNDLE") into $REL (the farm keeps running)"
    UNPACK="$(mktemp -d "$RELEASES/.unpack.XXXXXX")"
    tar -xzf "$BUNDLE" -C "$UNPACK"
    mv "$UNPACK/mobiledevicefarm" "$REL"
    rm -rf "$UNPACK"
    # Its own .git would make release-lib take the release for the main checkout.
    rm -rf "$REL/.git"
  else
    say "Building $TAG in $REL (the farm keeps running)"
    git -C "$MAIN" worktree add --detach "$REL" "$TAG" >/dev/null
  fi
  # Config and runtime data are shared by every release; only code is per release.
  ln -s "$MAIN/.env" "$REL/.env"
  mkdir -p "$DATA/provider-var"
  rm -rf "$REL/packages/provider/var"
  ln -s "$DATA/provider-var" "$REL/packages/provider/var"
  if [ -n "$BUNDLE" ]; then
    # The iOS helpers are Swift built for the bundling Mac's macOS; rebuild them
    # for this one (swiftc is local, no network) - a helper that fails to build
    # only means the MJPEG preview / no phone audio, as without it.
    for b in "$REL"/packages/provider-ios/native/*/build.sh; do
      [ -f "$b" ] && bash "$b" >/dev/null 2>&1 || true
    done
  else
    # --force: a turbo cache hit would replay build-info.json from an earlier build,
    # so /healthz would report the wrong commit for this release.
    (cd "$REL" && pnpm install --frozen-lockfile && pnpm build --force)
  fi
  touch "$REL/.built"
fi
echo "  $TAG → commit $(release_commit "$REL")"

[ "$MODE_ARG" = "--build-only" ] && { echo "Built; not switching (--build-only)."; exit 0; }

say "Database backup"
BACKUP="$("$MAIN/ops/backup-db.sh" "before-$TAG")"
echo "  $BACKUP"

say "Database migrations"
# tsx straight from node_modules (what `pnpm db:migrate` runs): an offline farm
# may have no pnpm. The server reads .env itself (loadEnv).
(cd "$REL/packages/server" && ./node_modules/.bin/tsx src/db/migrate.ts)

# First switch to releases: artifacts written by the in-place farm move to shared data.
if [ "$PREV" = "$MAIN" ] && [ -d "$MAIN/packages/provider/var" ] && [ ! -L "$MAIN/packages/provider/var" ]; then
  cp -Rn "$MAIN/packages/provider/var/." "$DATA/provider-var/" 2>/dev/null || true
fi

say "Switching to $TAG and restarting"
switch_to "$REL"

say "Health check (up to ${HEALTH_TIMEOUT}s)"
if ! wait_healthy "$REL"; then
  say "Deploy failed - switching back to $(basename "$PREV")"
  switch_to "$PREV"
  record "deploy $TAG FAILED → back to $(basename "$PREV") (backup $BACKUP)"
  wait_healthy "$PREV" || echo "WARNING: the previous release is not healthy either - check ./ops/farm.sh status"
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
