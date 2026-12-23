# iOS support — design and rollout plan

**English** · [Polski](../pl/ios-support.md)

A second-platform project: **controlling an iPhone/iPad the same way as
Android** (live preview + input), plugged into the existing farm. This document
is a plan, not a commitment: it states **what to reuse** from what we already
have, **what to build on top**, and **what iOS won't let us work around**.

Conclusions from market research (Sauce/BrowserStack/HeadSpin, open source:
Sonic, GADS, ws-qvh, go-ios, idb) set against the realities of our case: **real
phones, no jailbreak, a hardened app**.

---

## 0. Rollout status — plan vs reality (update)

The phases below were drafted **before** the build. What actually stands today
(the `@mdf/provider-ios` package + `packages/ios-agent`, server sessions
`routes/ios.ts`, the `web/IosControl.tsx` screen), and where reality changed the
plan:

| Plan assumption | How it turned out in practice |
|---|---|
| iOS 17+ tunnel = **RemoteXPC with root** | **Userspace, NO root** (`ENABLE_GO_IOS_AGENT=user`, `ios tunnel start --userspace`) — disproven. |
| Image via **QVH/H.264** (Phase 3) | **QVH blocked** (libusb/gousb vs macOS 26). The real path: **MJPEG from WDA** (30 fps), `<img>` front end. This is an interim, not the goal. |
| Input: WDA → idb → custom agent (Phase 6) | Straight to a **thin FastInput channel** — a WDA fork (`FBFastInputServer`, binary, persistent connection), `iproxy`. WDA over HTTP only for health/MJPEG/sessions. |
| Manual WDA pre-install (Phase 0) | **Zero-touch**: the provider installs WDA itself (`xcodebuild test` when the runner is missing; then a lightweight `ios runwda`), with a fixed port allocation per udid. Requires `WDA_TEAM`. |
| Per-provider routing (Phase 1) + registration (Phase 2) | **Done**: `apiBaseUrl` + `providerBaseFor`, `platform:'ios'` in Redis, the phone in the shared pool. |
| iOS sessions (Phase 4) | **Done**: `acquire`/`release` + an ownership guard in `routes/ios.ts`. |

Technical details and pitfalls: `packages/provider-ios/AGENTS.md` and
`README.md`. The rest of the document (phases 3/6/7, QVH, idb, density) is the
**target plan** — still the current direction, to which MJPEG/FastInput are a
bridge.

---

## 1. iOS realities that drive the design

On Android, scrcpy does both image **and** input with a single tool, on Linux.
iOS is two separate, closed layers plus a hard hardware requirement:

- **A Mac in the loop is unavoidable.** WebDriverAgent (the input layer) has to
  be built and signed in Xcode, and from **iOS 17+** the developer services hide
  behind a RemoteXPC/RSD tunnel that doesn't work reliably on Windows/Linux — a
  modern iPhone genuinely requires a **macOS host**. The iOS provider = a **Mac
  mini**.
- **Two layers instead of one:**
  - **Image** — the QuickTime screen-mirroring protocol over USB (H.264
    hardware-encoded on the phone), "dug out" with a tool like QVH.
  - **Input** — WebDriverAgent (XCUITest) or idb (HID). The only route without a
    jailbreak.
- **Signatures expire.** A free Apple ID → a profile valid for 7 days. **A paid
  Apple Developer account ($99/year) → a year.** In the farm: paid, plus an
  automated re-signing job.
- **Private APIs need upkeep.** The input layer and the tunnel break on every
  major iOS release (17/18/26). That's an ongoing cost, not a one-off.
- **`FLAG allowsScreenCapture` / DRM** — just like `FLAG_SECURE` on Android,
  protected screens (sensitive apps!) may come out black in the capture. Design
  for it, mark them "protected screen", don't report it as a failure.

**Conclusion:** this is not "adding a driver" but **a second platform with its
own host (a Mac), signing chain, and stack**. That's why the plan is phased, and
the first step is a measurable PoC on a single phone — before any decision on
full integration.

---

## 2. Guiding principle: reuse as much of what exists as possible

The biggest piece of good news: **the iOS image layer is very close to our
scrcpy**, and the most expensive part of the preview we already have.

What carries over directly:

| Element we have | How it serves iOS |
|---|---|
| **H.264 decoder in the browser** (`ScreenViewer`, WebCodecs) | QuickTime and scrcpy are both H.264 Annex B — once the frames are normalized, the front end decodes iOS with the same code |
| **WS framing** `[type:u8][pts:u64be][data]` (`scrcpy-stream-parser`) | the iOS provider hands over the image in the same format — the front end doesn't need to know it's an iPhone |
| **Stream ticket** (Redis, one-time, TTL) | unchanged — it applies to any provider |
| **hub + provider + shared Redis model** | the iOS provider registers identically; phones drop into **the same pool** |
| **`DeviceWorker` shape** (one per device, `streamUrl` with its own host, heartbeat, lazy start) | the iOS provider has a twin worker lifecycle |
| **Sessions, reservations, RBAC, audit, pools** | the server layers are platform-agnostic — they work on iOS unchanged |
| **Device list, dashboard** | the same, plus a platform marker (we already have `formFactor` phone/tablet — we add iOS/Android) |

What has to be **built from scratch**: the iOS provider (go-ios + QVH +
WDA/idb), per-provider command routing on the server, a platform-aware set of
tabs in the front end.

---

## 3. Target architecture

```
Browser (existing web app)
   │  UI, list, sessions — unchanged
   │  preview: WS H.264 straight to the provider (as today)
   ▼
Server (@mdf/server, remote)  ── shared Redis ──┐
   │  command routing PER-PROVIDER (new)          │ device registration
   ▼                                              │ (pub/sub, as today)
Android provider (Linux, adb+scrcpy)  ───────────┤
iOS provider (Mac mini)  ─────────────────────────┘
   ├─ go-ios: device list, iOS17+ tunnel, install/launch WDA
   ├─ QVH: QuickTime H.264 over USB  →  WS to the browser
   └─ WDA (:8100) / idb: input (tap/swipe/type)  ← commands from the server
```

Key point: **the preview goes browser → provider directly** (as it does today
with scrcpy), so the Mac mini has to be reachable on the network for viewers'
browsers — exactly the same condition as the "tester's phone on a laptop" idea
(see `dalszy-rozwoj.md` and the topology analysis). On a single LAN/VPN: fine.

### Density: ~10 phones per Mac

Goal: **~10 iPhones per Mac mini**. This is realistic and consistent with our
architecture — the provider is a single process with **N workers, one per
device** (exactly like the Android provider: each worker has its own `wsPort`
28004+). The iOS provider handles 10 workers, each with its own QVH + WDA +
tunnel. So "10 per Mac" is a matter of **hardware and configuration**, not
re-architecting the app.

What decides things at this density (the limit is **not CPU** — the video is
compressed H.264, the phones do the encoding, the Mac only forwards):

- **A powered USB hub, one phone per port.** This is *the* thing. A
  *bus-powered* hub resets under load and drags the phones down with it
  (disconnects seen with as few as 5 phones on a weak hub). You need a **powered
  hub** with real power to charge under load.
- **iOS 17+ tunnels — the most fragile layer.** Each device = its own RemoteXPC
  tunnel (root on the Mac). 10 tunnels work, but it's something to **watch and
  auto-restart** (daemon + monitoring). The main operational risk, not the Mac's
  horsepower.
- **macOS tuning**: raise the open-files limit (`launchctl limit maxfiles` — WDA
  is a "file hog"), **disable sleep**, phones trusted/supervised.
- **Power and heat**: 10 phones encoding their screens + WDA runs hot —
  ventilation and power from the hub, not the battery.
- **Network**: ~10 H.264 streams from the Mac is a few to a dozen-odd Mbps
  (usually ≤1 viewer per phone) — gigabit on the Mac mini with room to spare.

Ceiling: USB only becomes the main problem **above ~20 devices** — 10 is
clearly below that. Industrial scale exists (Agoda: 200 Mac minis for iOS CI),
so "N phones per Mac" is standard, not exotic.

---

## 4. Image layer — "as fast as possible"

> **UPDATE (verified on hardware, macOS 26):** native capture via
> **CoreMediaIO/AVFoundation DOES NOT WORK on macOS 26** — the iPhone does not
> show up as a video device, even with
> `kCMIOHardwarePropertyAllowScreenCaptureDevices` set in-process (checked:
> ffmpeg avfoundation, AVFoundation DiscoverySession, raw CoreMediaIO). Apple
> removed/changed the DAL plugin that did the QuickTime handshake. **Conclusion:
> the image goes through QVH** (below), which does its own handshake via libusb,
> so it doesn't depend on CoreMediaIO. Interim for right now: MJPEG from WDA.

Goal: scrcpy-class latency (tens of ms), not MJPEG (hundreds of ms).

- **Source:** the QuickTime protocol over USB → **QVH**
  (`quicktime_video_hack`). Reference for our model: **NetrisTV/ws-qvh** — iOS
  screen streaming over WebSocket (the same crew as ws-scrcpy). Hardware H.264,
  ~<30 ms, up to 60 fps, with audio (a bonus — the iOS preview can have sound).
- **Adapter to our format:** the iOS provider parses the NALs from QVH and
  **repackages them into our existing WS frames**
  (`PACKET_CONFIG`/`KEYFRAME`/`DELTA` + `pts`), so that `ScreenViewer` decodes
  them unchanged. This is the most important point of contact — all the rest of
  the preview (canvas, scaling, reconnect, ticket) is already ours.
- **Fallback:** MJPEG (WDA `:9100` or `go-ios screenshot`) — simpler to get
  running, but higher latency and CPU. Only in case of QVH trouble; not the
  goal.

QVH status: stable on macOS, on Linux "works, but it's hard" — which doesn't
matter anyway, because the host is a Mac.

---

## 5. Input layer — an order, not one shot

We design an **input-backend abstraction** in the provider (`InputBackend`), so
the implementation can be swapped without touching the rest:

```
interface InputBackend {
  tap(x, y); swipe(from, to, duration); touch(down|move|up, x, y, finger);
  typeText(s); key(home|volume±|lock); orientation(); ...
}
```

Order of implementation (from simplest to fastest):

1. **WDA** (`:8100`, XCUITest) — the market standard, best documented. Enough
   for manual control. Optimizations right away: **pre-install WDA** (skip
   `xcodebuild`, ~15 s of startup), **disable `waitForQuiescence`**, keep the
   process "warm", a persistent connection instead of a request per tap.
2. **idb** (Meta) — injection at the **HID** level, lower latency than WDA,
   independent of the app lifecycle. Meta is migrating off WDA to idb precisely.
   Swap the backend once WDA turns out too slow on gestures.
3. **A custom thin XCTest agent** (binary protocol + `IOHIDEvent` digitizer +
   shared with the video path) — **only once measurement** shows idb is still
   the bottleneck and video/network no longer is. Doable, but it's
   private-API-upkeep and **doesn't remove the Mac/signing/tunnel** (the agent is
   still an XCTest bundle).

Important: the "milliseconds" are about **input on the device**. The perceived
loop is still dominated by **video (encode+network+decode)** and topology (a
remote server = a WAN hop). First nail down fast video and network locality,
then input.

---

## 6. Server prerequisite: per-provider command routing

Today the server forwards **all** device commands to one hard-coded
`env.PROVIDER_API_URL` (it assumes a single provider). The iOS provider is a
**second provider on a different host (a Mac)** — without this routing its
commands would go to the Android provider.

The change (which also unblocks the "tester's phone on a laptop"):

- The provider **announces its API address** in the heartbeat (exactly as it
  already announces `streamUrl`) — a new field, e.g. `apiBaseUrl`.
- The server **stores it per-device/per-provider** (we have a `providerId`
  column; we add the address) and forwards to **that device's provider
  address**, not to the global env.
- `env.PROVIDER_API_URL` stays as the default for a single-machine setup
  (backward compatibility).

This is a change **focused in the server's forwarding layer** + one field on the
provider. The scaffolding (`providerId`, per-device `streamUrl`, `externalHost`)
is already there.

---

## 7. Feature map: what's 1:1, what's different, what's gone

| Feature (Android today) | iOS |
|---|---|
| List/pool, sessions, reservations, RBAC, audit | **1:1** (platform-agnostic server) |
| Live preview (H.264) | **1:1** after the QVH→our-frames adapter |
| Tap / swipe / long-press / text | **equivalent** via WDA/idb |
| Hardware keys | **different** — iOS only has Home/Volume/Lock (WDA) |
| Screenshot | WDA/`go-ios screenshot` |
| App install | **`.ipa`** (signed!) via go-ios/ideviceinstaller — not `.apk` |
| Restart | `go-ios`/idevicediagnostics reboot |
| Orientation | WDA |
| Clipboard | WDA (limited) |
| Session recording | **easier** — QVH already produces H.264 (+audio) to record |
| `adb shell` / Shell | **gone** — no equivalent without a jailbreak |
| Logcat | **different** — `idevicesyslog`/os_log via go-ios |
| Accessibility (font scale, TalkBack…) | **different model** — iOS Accessibility; partly via WDA, partly missing |
| Files (`/sdcard`) | **gone/limited** — app sandbox, `afc` only for your own |
| Remote debug (ADB reverse/forward) | **different** — none; possibly a service tunnel |
| UI inspector (`UiAutomation` tree) | **equivalent** — `source` from WDA (XCUITest tree) |

Conclusion for the front end: the tabs must be **platform-aware** — on iOS we
hide the Android-only ones (Shell, Files, part of Accessibility, ADB reverse),
and whatever has an equivalent we wire to a different backend.

---

## 8. Data and server changes

- **`devices.platform`** — the column already exists, but `device-subscriber.ts`
  **hard-codes `'android'`** on insert. The provider should supply the platform,
  and the subscriber should write it through (`state.platform ?? 'android'`).
- **Provider API address** — a new field (per-provider or per-device), for the
  routing in §6.
- **Hardware properties** — the same columns (`model`, `osVersion`,
  `sdkVersion`→ iOS version, `displayWidth/Height`, `formFactor`) are filled by
  the iOS provider from go-ios (`ProductType`, `ProductVersion`, screen size).
  The "don't overwrite a good reading with null" rule works the same way.
- The rest of the server (sessions, tickets, audit, settings) — unchanged.

---

## 9. Front-end changes

- **Platform marker** on the list and in `DeviceControl` (we already have
  phone/tablet markers — we add iOS/Android; the same pattern).
- **`DeviceControl` platform-aware**: the set of tabs depends on
  `device.platform` (the map from §7). Preview and mouse-gesture→input mapping —
  shared; the backend differs.
- **Gesture mapping** from mouse/touch to WDA/idb commands (video coordinates →
  screen points) — analogous to today's scrcpy touch code, a different
  recipient.
- The rest (login, navigation, feedback, settings) — unchanged.

---

## 10. Phased plan

Each phase has a goal and an **exit criterion** (what must work to move on).

**Phase 0 — Foundation (hardware/account).**
A Mac mini, an Apple Developer account, test phone(s) with Developer Mode. A
**powered USB hub** (one port per phone) — from the start, because we test
density early. macOS tuning: `launchctl limit maxfiles`, sleep disabled, phones
trusted. Pipeline: go-ios (list, `tunnel start` as a **per-device** service,
with monitoring/auto-restart), WDA built and **pre-installed**, a re-signing
automation.
*Exit:* the Mac sees the phone(s), the tunnels stand, WDA starts without
`xcodebuild`.

**Phase 1 — Per-provider command routing (server).**
The provider announces `apiBaseUrl`; the server forwards per-device.
Platform-agnostic.
*Exit:* a command to a device reaches the right provider (tested with a second
Android provider on a different host). Also unblocks the "tester's laptop".

**Phase 2 — iOS provider skeleton + registration.**
A new `@mdf/provider-ios` package (or a mode of the existing provider). go-ios →
read devices → publish to the shared Redis with `platform:'ios'`. Fix
`device-subscriber` (platform from the provider).
*Exit:* an iPhone **shows up in the shared pool/list** with model and iOS
version (no preview or control).

**Phase 3 — Image (the biggest synergy).**
QVH/ws-qvh → adapter to our WS frames → the existing `ScreenViewer`.
*Exit:* **a live preview of the iPhone in our app**, with measured latency and
fps. The "you can see it works" moment.

**Phase 4 — Input (WDA) + sessions.**
The `InputBackend` abstraction with a WDA backend. Session acquire/release for
iOS. Gesture mapping in the front end. WDA optimizations (no quiescence, warm
process).
*Exit:* **clicking/dragging/typing on the iPhone from the browser**.

**Phase 5 — Parity where it maps.**
Screenshot, `.ipa` install, restart, orientation, inspector (WDA tree). Front
end: platform-aware tabs (hiding Android-only ones).
*Exit:* iOS usable for manual testing on par with Android within the scope of
§7.

**Phase 6 — Input performance (optional).**
Swap the backend to **idb (HID)**; measure. A custom XCTest agent only if
measurement requires it.
*Exit:* input latency in the single-to-low-double-digit ms on the device.

**Phase 7 — Hardening / maintenance.**
Automated WDA re-signing before expiry, tunnel resilience (service, restart),
support for new iOS versions, liveness monitoring (WDA/tunnel/QVH).
*Exit:* the iOS farm stands without manual fiddling between versions/weeks.

---

## 11. Risks, costs, decisions

**Fixed costs**
- **Mac mini** — target **~10 phones per one** (see §3, "Density"). The limit is
  USB/power/tunnels, not CPU; ceiling ~20/Mac. With a bigger fleet: more Macs
  (each = a separate provider in the same pool).
- **A powered USB hub** (one port per phone) + power/ventilation for the fleet.
- **Apple Developer $99/year** (otherwise re-signing every 7 days).
- **Private-API upkeep** — engineer time on every major iOS release.

**Risks**
- **Density (USB/tunnels)**: at ~10/Mac the deciding factors are the powered hub
  and the stability of 10 iOS 17+ tunnels on one Mac — the most fragile layer. A
  bus-powered hub under load disconnects phones. Mitigation: a powered hub, the
  tunnel as a service with auto-restart, liveness monitoring; scale the phone
  count in the PoC.
- **iOS churn** (17/18/26): the tunnel/WDA/QVH break — Phase 7 is not a luxury.
- **Network topology**: the preview goes straight browser→Mac. A remote server +
  viewers over the internet → you need a VPN or to proxy the stream through the
  server (a bigger change). The same limitation as with the "tester's laptop".
- **`FLAG allowsScreenCapture`/DRM**: hardened apps' screens may come out black —
  like `FLAG_SECURE`. Mark them, don't report as an error.
- **Signing/provisioning**: a profile expiry = dead WDA. Automation +
  monitoring.

**Decisions to make before Phase 0**
1. **How many iOS phones** at the start (determines the number of Macs).
2. **Apple Developer account** — organizational or individual.
3. **Parity scope** — do we aim for "preview + basic control" or the full map
   from §7.
4. **Input**: start on WDA (quicker to deliver) or go straight to idb (lower
   latency, but more work up front). Recommendation: **WDA → measure → idb if
   needed**.

---

## 12. First step: a measurable PoC (one phone)

Before any decision on full integration — **a PoC outside the farm code**:

1. A Mac mini + go-ios `tunnel start` + a pre-installed WDA.
2. ws-qvh → preview in the browser; wire it to our `ScreenViewer` (frame
   adapter).
3. WDA tap/swipe/type driven by the mouse.
4. **Measure**: image latency (frame→screen), input latency (click→reaction),
   fps, WDA/tunnel stability over several hours.
5. **Scale the phone count** (1 → 4 → 10 on the same Mac, through a powered hub)
   and find where *your* first USB/tunnel/power pain shows up — that settles how
   many phones per Mac you'll actually sustain.

The PoC result (numbers + a pain list + real density) is the **input to the
decision** on whether and how far to do Phases 1–7. Nothing in the farm code
moves until that decision.

---

## References

- QVH — `github.com/danielpaulus/quicktime_video_hack`
- ws-qvh (iOS screen WS streaming) — `github.com/NetrisTV/ws-qvh`
- go-ios — `github.com/danielpaulus/go-ios`
- idb (HID) — `github.com/facebook/idb`
- pymobiledevice3 (iOS 17+ tunnel) — `github.com/doronz88/pymobiledevice3`
- Sonic (hub+iOS provider reference) — `github.com/SonicCloudOrg`
- GADS — `github.com/shamanec/GADS`
