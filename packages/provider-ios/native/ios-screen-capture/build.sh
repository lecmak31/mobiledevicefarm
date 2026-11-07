#!/bin/bash
# Builds ios-screen-capture into a .app (TCC: camera permission needs an Info.plist).
# Runs from `pnpm build` on macOS; elsewhere it's a no-op (no iPhones there).
set -euo pipefail
[ "$(uname)" = "Darwin" ] || { echo "ios-screen-capture: not macOS — skipped"; exit 0; }
command -v swiftc >/dev/null || { echo "ios-screen-capture: no swiftc — skipped (MJPEG preview stays)"; exit 0; }
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$DIR/IosScreenCapture.app"
mkdir -p "$APP/Contents/MacOS"
swiftc -O "$DIR/main.swift" -o "$APP/Contents/MacOS/IosScreenCapture" -framework AVFoundation -framework CoreMediaIO -framework CoreMedia
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>IosScreenCapture</string><key>CFBundleIdentifier</key><string>com.mobiledevicefarm.ios-screen-capture</string><key>CFBundleName</key><string>IosScreenCapture</string><key>CFBundlePackageType</key><string>APPL</string><key>LSBackgroundOnly</key><true/>
<key>NSCameraUsageDescription</key><string>Shows the connected iPhone's screen in the device farm.</string></dict></plist>
PLIST
codesign --force --sign - "$APP" >/dev/null 2>&1 || true
echo "ios-screen-capture: built $APP"
