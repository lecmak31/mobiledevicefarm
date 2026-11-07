#!/bin/bash
#
# Release a new version of the farm.
#
# The farm has ONE version number. Packages deploy together, in one `git pull`,
# so four separate numbers would always be equal and only multiply the places to
# forget one. The number marks a deployment, not a contract — the contract is
# `/api/v1` and stays the same regardless of version.
#
# This script exists because bumping by hand in a monorepo ends in mismatched
# numbers, and a tag applied "some other time" stops matching what was actually
# deployed.
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

KIND="${1:-}"
case "$KIND" in
  major|minor|patch) ;;
  *)
    echo "Usage: $0 {major|minor|patch}"
    echo
    echo "  First describe the changes under \"## Unreleased\" in CHANGELOG.md"
    echo "  (node ops/changelog.mjs draft makes a starting point) and commit it."
    echo
    echo "  patch  fixes with no visible behavior change"
    echo "  minor  release with a new feature or behavior change"
    echo "  major  change that requires action on update"
    exit 1
    ;;
esac

# Releasing with uncommitted changes would give a tag pointing at a commit that
# holds something other than what was built.
if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree is not clean — commit or stash changes before releasing:"
  git status --short
  exit 1
fi

# The description goes INTO the release: the tag message and the GitHub Release
# are made from it. Without a written entry we stop here, before bumping anything.
if ! node ops/changelog.mjs check 2>/dev/null; then
  node ops/changelog.mjs draft
  cat <<DRAFT

No release yet: describe the changes first.

  1. Rewrite the "## Unreleased" entry in CHANGELOG.md, in English — what
     someone updating the farm should expect, not the commit list.
  2. git commit -am "docs: changelog"
  3. $0 $KIND
DRAFT
  exit 1
fi

CURRENT="$(node -p "require('./package.json').version")"
NEXT="$(node -e "
  const [a, b, c] = '$CURRENT'.split('.').map(Number);
  const m = { major: [a + 1, 0, 0], minor: [a, b + 1, 0], patch: [a, b, c + 1] };
  console.log(m['$KIND'].join('.'));
")"

echo "Version: $CURRENT → $NEXT"

# All packages get the same number — this is one product, not libraries.
node -e "
  const fs = require('fs');
  const files = ['package.json', ...fs.readdirSync('packages').map((p) => 'packages/' + p + '/package.json')];
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    const content = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, content.replace(/\"version\": \".*?\"/, '\"version\": \"$NEXT\"'));
    console.log('  ' + file);
  }
"

node ops/changelog.mjs stamp "$NEXT"

git add -A
git commit -q -m "release: v$NEXT"
# Annotated tag carrying the changelog entry: `git show v0.5.3` answers when, by
# whom AND what changed, without opening the repository.
NOTES="$(mktemp)"
trap 'rm -f "$NOTES"' EXIT
{ echo "MobileDeviceFarm v$NEXT"; echo; node ops/changelog.mjs notes "$NEXT"; } > "$NOTES"
git tag -a "v$NEXT" -F "$NOTES" --cleanup=verbatim

cat <<SUMMARY

Released v$NEXT.

  Push:         git push && git push origin v$NEXT
                (GitHub turns the tag into a Release with the same description)
  On machine:   git fetch --tags && ./ops/deploy.sh v$NEXT
                (builds aside, backs up the DB, switches; health-checked, auto-reverts)
  Back:         ./ops/rollback.sh
  Check:        curl -s http://localhost:28001/healthz

After deploy the server and provider must report the same version — on a
mismatch the farm raises a warning on the dashboard itself.
SUMMARY
