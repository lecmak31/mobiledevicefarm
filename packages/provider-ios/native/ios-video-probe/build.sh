#!/bin/bash
# Builds the CMIO video probe (measurement tool, not used by the farm).
# Usage: build.sh && IosVideoProbe.app/Contents/MacOS/CmioProbe native 12
# WARNING: starting AND stopping a capture switches the iPhone's USB configuration —
# the go-ios tunnel and WDA die ~20 s later (notes/en/ios-preview-cmio.md).
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$DIR/IosVideoProbe.app"
mkdir -p "$APP/Contents/MacOS"
swiftc -O "$DIR/main.swift" -o "$APP/Contents/MacOS/CmioProbe" -framework AVFoundation -framework CoreMediaIO
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>CmioProbe</string><key>CFBundleIdentifier</key><string>com.mobiledevicefarm.ios-video-probe</string><key>CFBundleName</key><string>IosVideoProbe</string><key>CFBundlePackageType</key><string>APPL</string><key>LSBackgroundOnly</key><true/>
<key>NSCameraUsageDescription</key><string>Measures iPhone screen capture (device farm).</string></dict></plist>
PLIST
codesign --force --sign - "$APP" >/dev/null 2>&1 || true
echo "built: $APP"
