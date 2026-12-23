# Thin iOS input channel (Fast Input) - an add-on to WebDriverAgent

Our "thin WDA": we do **not** rewrite WebDriverAgent from scratch; instead we fork
the official **appium/WebDriverAgent** and bolt on a small binary input channel for
the **hot path** (tap / swipe / long-press). The rest of WDA (HTTP) stays for the
**cold path**: launching apps, the element tree/inspector, screenshots,
orientation - latency doesn't matter there.

Why this way: the latency we want to kill lives in WDA's HTTP/JSON layer +
waiting for "quiescence". Our channel bypasses that - a persistent TCP socket + a binary
protocol + **the same private event API** that WDA already links
(`XCPointerEventPath` + `XCSynthesizedEventRecord` +
`-[XCUIDevice eventSynthesizer]`). A latency gain without our own new
private API and without taking over maintenance for new iOS versions (that stays on
the WDA fork's side).

> **Screen preview is a separate layer** - not this add-on. The live image comes
> from H.264 capture from the iPhone over USB (natively on the Mac via CoreMediaIO;
> alternative: QVH), described in the iOS design notes kept outside the repository.
> This package is only about **input**.

## Status: v0, to be built and measured

- **Code** - a complete skeleton of the hot path: TAP, SWIPE, PRESS, TEXT,
  BUTTON(home), INFO + a host-side client.
- **Verified against WDA code** - the symbols and the event synthesis recipe come
  straight from appium/WebDriverAgent (the same calls).
- **NOT verified on a device** - none of this has been compiled or
  run on our side (no Mac in the environment where it was written). You do the first build and
  measurements; exactly how is described below.
- **Not done yet** (next steps after a successful v0): live DOWN/MOVE/UP
  (smooth drag via persistent event state - experimental, see
  `PROTOCOL.md`), Volume/Lock keys (no public API), orientation from the host.

## Contents

```
packages/ios-agent/
  README.md                          - this file
  PROTOCOL.md                        - binary protocol (host ↔ agent)
  WebDriverAgentLib/
    FBFastInputServer.h/.m           - add-on to drop into the WDA fork
  host/
    thin-input-client.mjs            - provider client (WejscieBackend) + smoke test
```

## Step by step

### 1. Fork WDA

```bash
gh repo fork appium/WebDriverAgent --clone
cd WebDriverAgent
```

### 2. Add the add-on to the WebDriverAgentLib target

Copy both files into the fork's library sources and add them to the
`WebDriverAgentLib` target in Xcode (drag them into the project or add them under
"Build Phases → Compile Sources"):

```bash
cp packages/ios-agent/WebDriverAgentLib/FBFastInputServer.{h,m} \
   WebDriverAgent/WebDriverAgentLib/
```

The file is **self-contained** - it declares the private API locally, so it doesn't depend
on the fork's header paths.

### 3. Start the server when WDA boots

Add **one line** where WDA starts its HTTP server - e.g. in
`WebDriverAgentLib/Routing/FBWebServer.m` in `-startServing`, or in the
`UITestingUITests` runner method:

```objc
#import "FBFastInputServer.h"
// ...
[[FBFastInputServer sharedServer] startOnPort:8300 error:nil];
```

The server lives in the same XCTest process as WDA, so `-[XCUIDevice
eventSynthesizer]` works in the same context.

### 4. Build and sign (your Mac + account)

```bash
xcodebuild build-for-testing \
  -project WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner \
  -destination 'id=<PHONE_UDID>' \
  -allowProvisioningUpdates \
  DEVELOPMENT_TEAM=<YOUR_TEAM_ID>
```

Signing: automatic management + your Development Team (developer account →
a one-year profile; free Apple ID → 7 days). The bundle id must be accepted for the
account.

### 5. Run the agent (without xcodebuild at startup)

In the farm we pre-install WDA and start it quickly via go-ios (skipping
the ~15 s `xcodebuild` overhead). iOS 17+ requires a tunnel:

```bash
sudo ios tunnel start                       # iOS 17+, as a service/root
ios runwda --udid=<UDID>                     # starts WDA (and our server)
ios forward 8300 8300 --udid=<UDID>          # host:8300 → phone:8300
```

### 6. First test - "does it inject at all"

```bash
node packages/ios-agent/host/thin-input-client.mjs info
node packages/ios-agent/host/thin-input-client.mjs tap 100 200
node packages/ios-agent/host/thin-input-client.mjs swipe 200 600 200 200 300
```

`info` should return the screen size; `tap`/`swipe` should move the phone's screen.
This is the gate: if it works, the technique is confirmed and you can measure
latency and build on it.

## Measuring latency (the point of the whole exercise)

Measure the same thing two ways and compare:

1. **Our channel**: `tap` via `thin-input-client` → time until the screen reacts
   (on a preview recording, counting frames).
2. **Plain WDA (HTTP)**: the same tap via `POST /session/.../wda/tap` → time until
   the reaction.

The difference is the gain from bypassing HTTP + quiescence. To be fair: the "milliseconds" apply to
**injection on the device**. The perceived loop is dominated anyway by
**video + network** (remote server = a WAN hop) - which is why you should first get a fast
preview working (CoreMediaIO), and only then judge how responsive the control is.

## When it doesn't link / doesn't work

- **Unknown symbols `XCPointerEventPath`/`XCSynthesizedEventRecord`** when
  building → the signatures shifted between Xcode versions. Compare with
  `PrivateHeaders/XCTest/` in your WDA fork and fix the declarations in
  `FBFastInputServer.m` (they are gathered in one place at the top).
- **`eventSynthesizer` returns nil** → check that the server starts in the
  runner process (not a separate one), after WDA is already up.
- **`tap` does nothing, no error** → probably the wrong orientation/points; in
  v0 we assume portrait. Verify `info` and the point mapping.
- **Connection refused** → `ios forward` is missing or the iOS 17+ tunnel isn't up.

## Integration with the provider (later)

`host/thin-input-client.mjs` exports `ThinInputClient` - this is the
`WejscieBackend` from the iOS design notes. The iOS provider keeps one instance
per phone (one worker = one connection), and the front end maps mouse/touch gestures to
`tap`/`swipe`/`press` (video coordinates → screen points via `info`). The cold
path (element tree, launch, screenshot) runs in parallel over WDA's HTTP.
