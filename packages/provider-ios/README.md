# @mdf/provider-ios

Farm provider for **iOS** devices - the counterpart of `@mdf/provider` (Android), but
for iPhones/iPads. It discovers phones, registers them in the shared pool (Redis),
exposes an HTTP command API for the server and **looks after WDA itself** (starts it,
checks its health, restarts it when it degrades).

The full design and decisions are in design notes kept outside the repository. The
thin input channel and the WDA fork: `packages/ios-agent`.

## What it does

- **Pool registration**: publishes device state on `mdf:device:*` (like Android),
  with `platform:'ios'` and `apiBaseUrl` - the phone lands in the same list as the Androids.
- **HTTP API** (`:27905`): `/devices/:serial/{tap,swipe,input,button}` → thin
  FastInput channel; `/devices/:serial/mjpeg` → preview proxy; `/healthz` → supervision.
- **WDA lifecycle**: go-ios tunnel (userspace, no root) + `ios runwda` per phone,
  forwards (iproxy), two-layer health (WDA HTTP + FastInput), auto-restart.
- **MJPEG preview** raised to 30 fps (WDA defaults to 10).

## Machine requirements (Mac)

- **macOS + Xcode** (WDA is an XCTest bundle).
- **go-ios** (`npm i -g go-ios`) - tunnel + `runwda`. The userspace tunnel does not need root.
- **libimobiledevice/iproxy** (`brew install libimobiledevice`) - port forwards
  and reading device info, battery and storage via `ideviceinfo` over USB. When
  the tool is unavailable, the readout falls back to go-ios with a timeout.
- **ffmpeg** (`brew install ffmpeg`) - screen recording (MJPEG → MP4). Only needed for
  the "Record" tab; everything else works without it, only recording will return an error.
- **WDA fork** (thin input channel) applied to the Xcode project:
  ```bash
  packages/ios-agent/scripts/apply-to-wda.sh ~/WebDriverAgent
  ```
- Phone: Developer Mode, trusted certificate, **Auto-Lock = Never** (so that WDA does not
  die after the screen goes to sleep). These are the only physical steps per device.

**Zero-touch:** the provider installs WDA on the phone by itself - when a connected phone
has no runner, `restartWda` runs `xcodebuild test` (build+install+run), and subsequent
restarts use the lightweight `ios runwda`. The default signing team is `ABCDE12345`;
override it with `WDA_TEAM` for a different Apple account. With an empty `WDA_TEAM` you
have to build once by hand:
```bash
xcodebuild build-for-testing -project .../WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner -destination 'id=<UDID>' -allowProvisioningUpdates \
  DEVELOPMENT_TEAM=<TEAM> PRODUCT_BUNDLE_IDENTIFIER=com.mobiledevicefarm.wda
```
The provider assigns host ports itself (a fixed offset per udid in `~/.mdf-ios-ports.json`),
so connecting/disconnecting a phone does not affect the ports of the others.

## Running

**Standalone (dev):**
```bash
pnpm --filter @mdf/provider-ios dev      # tsx
# or build + start:
pnpm --filter @mdf/provider-ios build && node packages/provider-ios/dist/index.js
```

**As a farm service (supervisor):** the iOS provider is meant for a Mac, not every machine,
so we override `USLUGI` with `MDF_USLUGI`:
```bash
MDF_USLUGI="server provider-ios" ./ops/farm.sh restart
```
The supervisor watches `/healthz` (:27905) and restarts on failure. On a dedicated Mac,
add `export MDF_USLUGI="server provider-ios"` to your profile so it survives a reboot.

## Configuration (env)

| Variable | Default | Description |
|---|---|---|
| `REDIS_URL` | `redis://localhost:6379` | farm pool |
| `PROVIDER_ID` | `ios-<host>` | provider identity |
| `IOS_API_PORT` | `27905` | HTTP API (outside the Android stream range 28004+) |
| `WDA_LAUNCHER` | `go-ios` | `go-ios` (lightweight) or `xcodebuild` (fallback) |
| `WDA_BUNDLE` | `com.mobiledevicefarm.wda` | WDA bundle |
| `WDA_TEAM` | `ABCDE12345` | signing team; an empty value disables zero-touch WDA installation |
| `WDA_LIFECYCLE` | `1` | WDA auto-restart (0 = manual) |
| `MJPEG_FRAMERATE` | `30` | preview fps (lower it over WAN/with many phones) |
| `FASTINPUT_PORTS` / `MJPEG_PORTS` / `WDA_PORTS` | - | `udid:port,…`; unset = fixed offset per udid |

## A note on memory/scale

`go-ios runwda` ≈ 38 MB/phone (vs ~103 MB for `xcodebuild`). A dozen or so phones
≈ ~1 GB of host memory - the limit is USB/hubs and tunnels, not RAM.

## SIM and health on the device list

In its heartbeat the provider publishes the battery level, power source, storage usage
and the confirmed SIM state. The USB readout is shared with the "Device" tab
and cached for 60 seconds; a manual "Refresh" fetches fresh data.
A failed readout does not erase previously stored values.

`SIMStatus` distinguishes a missing card from the ready state or a PIN/PUK lock.
The tray status alone does not determine whether an eSIM is present. The carrier and the
physical/eSIM type are shown only when the phone reports them explicitly; without them
the list shows a generic "SIM present" or no readout. Phone numbers and card identifiers
are not published in the device state.

The standard iOS battery readout does not expose the temperature in a known unit,
so the provider leaves it empty.

## Accessibility - VoiceOver

The "Accessibility" tab on iOS lets you read, enable and disable VoiceOver
(the TalkBack counterpart). It uses `ios voiceover get|enable|disable` via go-ios,
without modifying WDA; it requires a go-ios version that supports these commands and a
connection to the phone. The commands have a timeout, and each change is confirmed by a readout.
On error, the interface lets you refresh the state instead of assuming it is off.

Before the first change in a session, the server saves the VoiceOver state. The end of the
session (including a forced or automatic one) restores this snapshot if
`DEVICE_CLEANUP_ENABLED` is enabled. A session without accessibility changes does not touch
VoiceOver. The `cleanup.keepInstalled` exceptions and the WDA runner protection still apply.

The screen reader's audio plays on the phone; the MJPEG stream does not carry it
to the browser. VoiceOver changes how gestures work on iOS.
