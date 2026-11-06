#!/bin/bash
#
# Build the UI-tree dump daemon (mdf-uidump.jar) without Gradle.
#
# Like packages/agent: one class, zero dependencies, so we call the SDK tools
# directly. Even simpler here — app_process runs a bare `main()`, so there's no
# manifest and no resources. Only javac and d8 remain.
#
# The result is a dex-jar in vendor/ (next to scrcpy-server.jar) — a committed
# file, like scrcpy-server.jar, so the provider has it without building locally.
#
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
[ -d "$SDK" ] || { echo "No Android SDK at $SDK"; exit 1; }

BUILD_TOOLS="$(ls -d "$SDK"/build-tools/* | sort -V | tail -1)"
PLATFORM="$(ls -d "$SDK"/platforms/* | sort -V | tail -1)"
ANDROID_JAR="$PLATFORM/android.jar"
OUT="$DIR/../../vendor/mdf-uidump.jar"

echo "SDK:        $BUILD_TOOLS"
echo "Platform:   $(basename "$PLATFORM")"

rm -rf build && mkdir -p build/classes

# --release 11: same as packages/agent — d8 accepts it and avoids newer bytecode
# that older tools wouldn't swallow.
javac --release 11 -nowarn \
  -classpath "$ANDROID_JAR" \
  -d build/classes \
  $(find src -name '*.java')

"$BUILD_TOOLS/d8" --min-api 26 --output build build/classes/dev/mdf/uidump/*.class

# Dex-jar = a zip with classes.dex at the root (how app_process loads it via CLASSPATH).
rm -f "$OUT"
(cd build && zip -q "$OUT" classes.dex)

echo "Built:      $OUT ($(ls -la "$OUT" | awk '{print $5}') B)"
