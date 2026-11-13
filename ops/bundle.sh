#!/bin/bash
#
# Build an offline bundle of a tagged release - for a farm machine with no
# internet (no npm registry, no GitHub). See docs/en/versioning.md.
#
# The bundle is the release ready to run: the code at <tag> with its git history
# (tags included, for deploy/rollback), node_modules installed, everything built,
# and Chrome DevTools frontend builds for the "Full DevTools" button (the provider
# serves them from disk when it can't reach Google).
#
# Usage: ops/bundle.sh <tag> [--devtools <revision>]...
#   e.g. ops/bundle.sh v0.7.3 --devtools 049750111b1e5c11565c792b2aeed5541f332bad
#
# Without --devtools the bundle takes the frontend builds already on this machine
# (packages/provider/vendor/devtools-frontend/). A revision not there yet is
# downloaded (a few minutes each). The revision is shown in the provider log when
# DevTools opens ("DevTools target prepared … revision"), or ask the phone's
# Chrome: chrome://version → the hash after "@".
#
# The bundle carries native modules for THIS machine's CPU and OS (darwin-arm64
# here) - the farm machine must match.
#
set -euo pipefail

MAIN="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
TAG="${1:-}"
[ -n "$TAG" ] || { echo "Usage: $0 <tag> [--devtools <revision>]..."; exit 1; }
shift
REVS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --devtools) REVS+=("${2:?--devtools needs a revision}"); shift 2 ;;
    *) echo "Unknown argument: $1"; exit 1 ;;
  esac
done

git -C "$MAIN" rev-parse -q --verify "refs/tags/$TAG^{commit}" >/dev/null \
  || { echo "No tag $TAG. Make one with ops/release.sh {patch|minor|major}."; exit 1; }

LOCAL_FE="$MAIN/packages/provider/vendor/devtools-frontend"
if [ ${#REVS[@]} -eq 0 ] && [ -d "$LOCAL_FE" ]; then
  while IFS= read -r d; do REVS+=("$d"); done < <(ls -1 "$LOCAL_FE" | grep -E '^[0-9a-f]{7,40}$' || true)
fi

ARCH="$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m)"
OUT_DIR="$MAIN/dist-bundles"
OUT="$OUT_DIR/mdf-$TAG-offline-$ARCH.tar.gz"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
APP="$WORK/mobiledevicefarm"

echo "==> Checking out $TAG"
git clone --quiet "$MAIN" "$APP"
git -C "$APP" checkout --quiet --detach "$TAG"
# The farm machine can't reach this clone's origin (a path on this machine).
git -C "$APP" remote remove origin

echo "==> Installing dependencies and building (this machine has the internet)"
# --force: a turbo cache hit would replay build-info.json from another build.
(cd "$APP" && pnpm install --frozen-lockfile && pnpm build --force)

if [ ${#REVS[@]} -gt 0 ]; then
  echo "==> DevTools frontend: ${REVS[*]}"
  mkdir -p "$APP/packages/provider/vendor/devtools-frontend"
  for rev in "${REVS[@]}"; do
    if [ -d "$LOCAL_FE/$rev" ]; then
      cp -R "$LOCAL_FE/$rev" "$APP/packages/provider/vendor/devtools-frontend/"
    else
      node "$MAIN/ops/fetch-devtools-frontend.mjs" "$rev" "$LOCAL_FE"
      cp -R "$LOCAL_FE/$rev" "$APP/packages/provider/vendor/devtools-frontend/"
    fi
  done
else
  echo "WARNING: no DevTools frontend in the bundle - \"Full DevTools\" needs the internet on the provider."
  echo "         Add one: $0 $TAG --devtools <revision>"
fi

cat > "$APP/BUNDLE" <<EOF
tag=$TAG
commit=$(git -C "$APP" rev-parse --short HEAD)
arch=$ARCH
node=$(node -v)
built=$(date -u +%Y-%m-%dT%H:%M:%SZ)
devtools=${REVS[*]:-}
EOF

echo "==> Packing"
mkdir -p "$OUT_DIR"
tar -C "$WORK" -czf "$OUT" mobiledevicefarm
echo
echo "Bundle: $OUT ($(du -h "$OUT" | cut -f1))"
echo "SHA-256: $(shasum -a 256 "$OUT" | cut -d' ' -f1)"
echo
echo "On the farm machine (no internet needed):"
echo "  ./ops/deploy.sh --bundle $(basename "$OUT")"
