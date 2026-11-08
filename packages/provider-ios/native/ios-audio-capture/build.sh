#!/bin/bash
#
# Builds the `ios-audio-capture` helper into a `.app` bundle.
#
# Why a .app, not a bare binary: camera/microphone access (the iPhone's muxed
# device counts as both) requires TCC permissions, which are only granted to an
# app with an `Info.plist` (NSCameraUsageDescription / NSMicrophoneUsageDescription).
# A bare binary crashes on access.
#
# Signing: ad-hoc (`-`) for now. Works, but TCC remembers consent per signature,
# so it may ask again after every rebuild. For production, sign with the team
# certificate (WDA_TEAM): `codesign --sign "$WDA_TEAM" ...`.
#
# Usage: packages/provider-ios/native/ios-audio-capture/build.sh
set -euo pipefail
[ "$(uname)" = "Darwin" ] || { echo "ios-audio-capture: not macOS — skipped"; exit 0; }
command -v swiftc >/dev/null || { echo "ios-audio-capture: no swiftc — skipped (no phone audio)"; exit 0; }

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$DIR/IosAudioCapture.app"
BIN="$APP/Contents/MacOS/IosAudioCapture"

echo "==> compiling main.swift"
mkdir -p "$APP/Contents/MacOS"
swiftc -O "$DIR/main.swift" -o "$BIN" \
  -framework Foundation -framework AVFoundation -framework CoreMediaIO

echo "==> Info.plist (TCC permissions)"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>IosAudioCapture</string>
  <key>CFBundleIdentifier</key><string>com.mobiledevicefarm.ios-audio-capture</string>
  <key>CFBundleName</key><string>IosAudioCapture</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSBackgroundOnly</key><true/>
  <key>NSCameraUsageDescription</key><string>Captures video/audio from the connected iPhone (device farm).</string>
  <key>NSMicrophoneUsageDescription</key><string>Captures audio from the connected iPhone (VoiceOver in the preview).</string>
</dict></plist>
PLIST

echo "==> ad-hoc signing (production: WDA_TEAM certificate)"
codesign --force --sign "${WDA_TEAM:--}" "$APP" >/dev/null 2>&1 || codesign --force --sign - "$APP" >/dev/null 2>&1 || true

echo "built: $APP"
echo "test:  $BIN list"
