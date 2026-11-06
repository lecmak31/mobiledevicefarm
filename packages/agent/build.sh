#!/bin/bash
#
# Build the APK without Gradle.
#
# The app has four classes and zero dependencies, so Gradle would add hundreds
# of megabytes and its own versioning just to invoke four SDK tools. Here we call
# them directly: aapt2 (resources and manifest), javac, d8 (dex), zipalign and
# apksigner.
#
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
[ -d "$SDK" ] || { echo "No Android SDK at $SDK"; exit 1; }

BUILD_TOOLS="$(ls -d "$SDK"/build-tools/* | sort -V | tail -1)"
PLATFORM="$(ls -d "$SDK"/platforms/* | sort -V | tail -1)"
ANDROID_JAR="$PLATFORM/android.jar"

echo "SDK:        $BUILD_TOOLS"
echo "Platform:   $(basename "$PLATFORM")"

rm -rf build && mkdir -p build/classes build/dex

# Manifest without resources — the app draws its screen in code, so there is
# nothing to compile but the manifest itself.
"$BUILD_TOOLS/aapt2" link \
  -I "$ANDROID_JAR" \
  --manifest AndroidManifest.xml \
  -o build/app-unsigned.apk \
  --auto-add-overlay

javac --release 11 -nowarn \
  -classpath "$ANDROID_JAR" \
  -d build/classes \
  $(find src -name '*.java')

"$BUILD_TOOLS/d8" --lib "$ANDROID_JAR" --output build/dex \
  $(find build/classes -name '*.class')

(cd build/dex && zip -q ../app-unsigned.apk classes.dex)

# The signing key is created once and kept — Android compares the signature on
# every install, so a new key would mean uninstalling the agent from every phone.
# The keystore is LOCAL (outside the repo, see .gitignore); the password can be
# overridden via AGENT_KEYSTORE_PASS, zero-config by default.
KEYSTORE_PASS="${AGENT_KEYSTORE_PASS:-mdfagent}"
if [ ! -f mdf-agent.keystore ]; then
  keytool -genkeypair \
    -keystore mdf-agent.keystore -storepass "$KEYSTORE_PASS" -keyalg RSA -keysize 2048 \
    -validity 10000 -alias mdf -dname "CN=MDF Agent, O=MobileDeviceFarm"
  echo "created signing key (mdf-agent.keystore)"
fi

"$BUILD_TOOLS/zipalign" -f -p 4 build/app-unsigned.apk build/app-aligned.apk
"$BUILD_TOOLS/apksigner" sign \
  --ks mdf-agent.keystore --ks-pass "pass:$KEYSTORE_PASS" --ks-key-alias mdf \
  --out build/mdf-agent.apk build/app-aligned.apk

echo
echo "Done: $DIR/build/mdf-agent.apk"
echo
echo "Install on a phone (once per device):"
echo "  adb -s <serial> install -r build/mdf-agent.apk"
echo "  adb -s <serial> shell pm grant dev.mdf.agent android.permission.WRITE_SECURE_SETTINGS"
echo "  adb -s <serial> shell am start -n dev.mdf.agent/.StatusActivity"
