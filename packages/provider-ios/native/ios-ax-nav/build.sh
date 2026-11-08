#!/bin/bash
# Builds ios-ax-nav (accessibility navigation). Needs Go; without it the feature
# is off and the rest of the farm works as before.
set -euo pipefail
[ "$(uname)" = "Darwin" ] || { echo "ios-ax-nav: not macOS — skipped"; exit 0; }
command -v go >/dev/null || { echo "ios-ax-nav: no Go — skipped (no accessibility navigation)"; exit 0; }
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"
go build -o ios-ax-nav . || { echo "ios-ax-nav: build failed — skipped"; exit 0; }
echo "ios-ax-nav: built $DIR/ios-ax-nav"
