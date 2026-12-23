# iOS installation — step by step

**English** · [Polski](../pl/ios-setup.md)

A concrete guide to connecting an iPhone to the farm. The design/rationale is in
[wsparcie-ios.md](ios-support.md) — here only **what to do**.

First set up the farm core (server+web) per [README.md](../../README.md) → "Install on a new
machine". iOS is **an additional provider on a Mac**.

## Requirements

- **macOS + Xcode** (to build WebDriverAgent).
- **go-ios** in PATH (`brew install go-ios` or from the repo).
- An iPhone with **Developer Mode ON** (Settings → Privacy & Security →
  Developer Mode), unlocked, trusted for this Mac.
- **An Apple Team** (to sign WDA). A free "Personal Team" is enough for a test
  (cert valid **7 days**); for a permanent farm — a paid dev account.

## Steps

### 1. Sign in to your Apple ID in Xcode
Xcode → Settings → Accounts → "+" → Apple ID → sign in.
Without this the build will fail to sign with **"No Account for Team …"**.

### 2. Determine your Team ID
```bash
defaults read com.apple.dt.Xcode IDEProvisioningTeamByIdentifier
```
Look for `teamID` next to your "(Personal Team)". **This is NOT** the value in
parentheses from `security find-identity` — that is the certificate name, not the
Team ID.

### 3. Prepare the WebDriverAgent project
This repo contains only **our add-on** (`FBFastInputServer`) + a script, not the
whole WDA. Clone the official WDA and apply the add-on:
```bash
git clone https://github.com/appium/WebDriverAgent /path/WebDriverAgent
packages/ios-agent/scripts/apply-to-wda.sh /path/WebDriverAgent
```
(The script requires `ruby` + the `xcodeproj` gem: `gem install --user-install xcodeproj`.)

### 4. Fill in the local `.env`
```
WDA_TEAM=<Your Team ID from step 2>
WDA_BUNDLE=com.mobiledevicefarm.wda
WDA_PROJECT=/path/WebDriverAgent/WebDriverAgent.xcodeproj
```

### 5. Start the farm with the iOS provider
`farm.sh` by default does **not** start provider-ios — pass it explicitly (also
for `stop`):
```bash
MDF_SERVICES="server provider provider-ios" ./ops/farm.sh start prod
```

### 6. Zero-touch install of WDA
After the phone is plugged in the provider will itself build + sign + install WDA
(`xcodebuild test`, ~a few min; then a light `ios runwda`). In the log:
`~/Library/Logs/mdf/provider-ios.log`.

### 7. Trust the certificate on the phone
On the first run iOS will refuse to start an untrusted app. On the iPhone:
**Settings → General → VPN & Device Management → (developer app) → Trust**.
With a free team this has to be repeated **after every rebuild**.

Done — the device will appear on the list, preview and control work.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `No Account for Team "XXX"` | no Apple ID in Xcode or wrong Team ID | step 1 and 2 |
| `failed to get PID: pidFromResponse` | certificate not trusted on the phone | step 7 (Trust) |
| `WDA project not found` | missing `WDA_PROJECT` / wrong path | step 3 and 4 |
| Device not visible, port 27905 dead | provider-ios did not start | step 5 (`MDF_SERVICES`) |
| WDA dies at night every ~16 min ("lost connection to testmanagerd") | the Mac goes to sleep | the supervisor keeps the Mac awake (`caffeinate`); check that `MDF_ALLOW_SLEEP=1` is not set |
| "cannot install, set WDA_TEAM" | an empty `WDA_TEAM` disables zero-touch | step 4 |

## Notes

- **Control (tap/swipe/press) goes through WDA** (`/actions`) — reliable on iOS 18
  and iOS 27. (The experimental "FastInput" on 8300 is unverified; not used for
  input.)
- **Preview**: by default **MJPEG** from WDA (evenly paced, smooth; front-end
  `<img>`). Native **H.264** over USB (CoreMediaIO, higher fps) is optional —
  enable `IOS_VIDEO=1` in `.env`. On some hardware H.264 stutters "on frames",
  which is why it is not the default; the front-end falls back to MJPEG anyway
  when the native one yields no frames.
- **Density**: ~10 phones per one Mac (each: go-ios tunnel + WDA + ports).
- A corporate/paid team and a permanent Mac: see
  [przeniesienie-ios.md](ios-relocation.md).
