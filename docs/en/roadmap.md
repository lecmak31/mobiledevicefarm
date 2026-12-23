# Possible directions for further development

**English** · [Polski](../pl/roadmap.md)

Candidates for future features, not commitments. Conclusions from market research
(commercial farms: BrowserStack, Sauce Labs, LambdaTest, AWS Device Farm, Kobiton,
HeadSpin, Perfecto, pCloudy; emulator-based: Genymotion, Appetize; open-source:
DeviceFarmer/STF, Appium) set against what the farm **already has**, and the
realities of our case: **real phones, ADB without root, testing hardened apps**.

Ranked by (value to the user) × (feasibility without root) × (how close it is to
what already works). Each item says what it can build on.

> **Update (after iOS went to production).** This document was written as
> "Android-only, iOS out of scope". That is no longer true: iOS is alive (go-ios + WDA +
> FBFastInput + MJPEG + control + VoiceOver + audio on the laptop — see
> [ios-audio-voiceover.md](ios-audio-voiceover.md)), but it is **thin** compared with
> Android. So the biggest axis of development is now **iOS parity** (Gap #1), not
> just new features (Gap #2).

## Our edge (what not to break)

The real differentiator: **a clean, unrooted, physical device passes RASP /
Play Integrity / Frida-detection checks** — where emulator farms (Genymotion,
Appetize) and rooted labs fail by definition (a hardened app detects them as a
non-device). Interactive open-source farms have essentially died out (STF is
barely breathing and is Android-only, Sonic is archived, appium-device-farm cut
streaming), so our architecture (scrcpy + go-ios + WDA) is today mostly DIY
assemblies. On top of that we have a layer the big clouds do not provide, or
provide poorly: accessibility/VoiceOver, remote ADB with per-user keys, fleet
health, the session action log, bookings, RBAC. **Do not root** — biometrics and
pinning MITM are not worth losing this edge.

## An honest envelope — the hard limits of EVERY clean farm

Confirmed by market research: these are not gaps on our side, they are the limits
of physics. Do not promise them to stakeholders.

- **`FLAG_SECURE` / iOS `isCaptured`** black out the image (scrcpy, `screenrecord`,
  `screencap`, MJPEG, CoreMediaIO) precisely on login/PIN/balance screens.
  Preview and recording go blind exactly where they would be most useful — design
  around it, label it "protected screen", do not report it as a failure.
- **Traffic MITM with pinning = impossible on a clean device.** All the
  competitors' "network logs/HAR" are a proxy + their own CA; sensitive apps pin in
  multiple layers and ignore the proxy. Any bypass (root / repackaging / Frida)
  trips RASP. BrowserStack itself documents that pinning breaks their capture.
  Honest traffic interception requires a pinning-free build from the app team, not
  farm tricks.
- **Biometrics (login) on a real phone** — injection works only on a
  simulator/emulator (which will fail RASP). On a real device = a human finger or a
  PIN fallback (`locksettings set-pin`).
- **Mock GPS for sensitive apps** — Android exposes `isFromMockProvider()`, iOS has
  no persistent spoof on real hardware. Value mainly for consumer apps.
- **The plumbing is partly detectable** — USB debugging/developer options are
  readable by the app (Appdome detects ADB and screen mirroring). Scrcpy requires
  debugging to be enabled. Some hardened apps warn/degrade when dev options are on.

**The honest envelope: functional and exploratory testing of NON-hardened paths,
on a trusted device that passes attestation.** Not: pinning MITM, biometrics,
persistent GPS spoofing, previewing secure screens.

## Done

### ✅ In use
- **Session video recording** — Android `screenrecord` → MP4; iOS ffmpeg from
  MJPEG → MP4. Both through the artifacts pipeline.
- **Deep-link launcher** — Android `VIEW` intent + camera intent; iOS `open-url`.
- **Device audio on the laptop** — Android Opus (scrcpy); iOS PCM via
  CoreMediaIO ([ios-audio-voiceover.md](ios-audio-voiceover.md)).
- **Accessibility (basics)** — Android: TalkBack, font scale, contrast/color-blindness,
  display size, **WCAG 2.2 audit + a test at 200% font**; iOS: VoiceOver.

### 🧪 Done — pending hardware testing
Implemented, typecheck/tests/lint green, but **not verified live**
(each has, in parentheses, what to check on the farm):
- **iOS stream security** — an MJPEG ticket + `/stream/disconnect` in teardown.
  (Check: preview requires a ticket and goes dark after release; only the session holder sees it.)
- **iOS session cleanup** — return to the home screen + clipboard clearing (best-effort);
  `mediaPaused` stays `false` (no reliable mechanism on iOS). (Check: the clipboard is actually cleared.)
- **Long press (iOS)** — a UI gesture (500 ms timer) → `PRESS` over the thin channel.
  (Check: it opens the context menu; does not collide with tap/swipe.)
- **iOS accessibility audit** — the shared WCAG engine (`@mdf/shared/a11y-audit`) + the WDA tree
  + a screenshot, without the 200% variant. Android untouched (33+203 tests green).
  (Check: results on real app screens.)
- **Crash/ANR capture** — Android: from logcat `FATAL EXCEPTION`/`ANR in` **plus
  native tombstone/SIGSEGV** (unit tests, 6); iOS: go-ios reports
  (`crash ls`/`cp`, best-effort). Artifact `kind:'crash'`, **preview in the UI** (a modal
  in "Artifacts"). (Check: a real crash in a session; the `ios crash cp` syntax per go-ios version.)
- **SMS/OTP reader (Android)** — an SMS tab in control (`content query`
  content://sms/inbox, no root, with a SIM card), highlighting and copying the code;
  behind the `sms.reader.enabled` setting (off by default), `device:control` + audit.
  (Check: reading SMS on a phone with a card; enable the flag in Settings.)
- **Android remote debugging (adb + IDE/JDWP)** — three defects fixed that made the
  debug session die after ~30 min / on release: keepalive (an open connection =
  activity, `userActivity` instead of `data`, the `REMOTE_DEBUG_MAX_HOLD_MS` limit),
  `stopRemoteDebug` (does not hang), closing the bridge in `domknijUrzadzenie`
  (expiry/booking). Additionally: a port pool with reuse, an admin does not replace
  the owner's keys, `status` with diagnostics, `docs/en/android-remote-debug.md`.
  (Check on hardware: `adb connect` + attach from Android Studio, a breakpoint >30 min,
  release, unplug/replug the phone. `adb reverse` does not work as a rule.)

---

## Gap #1 — iOS parity (Android has it, iOS does not). The biggest cheap value.

Closest to what already works — often a port of existing logic/UI.

| Feature (Android has it) | iOS state | Value | Effort | Build on |
|---|---|---|---|---|
| **Live drag in the UI** (DOWN/MOVE/UP) | the agent skips 0x02–0x04 (only SWIPE and PRESS) | medium (drag-and-drop) | medium (work in the agent, not just the UI) | `FBFastInputServer.m`, `PROTOCOL.md` |
| **Clipboard get/set** (interactive) | none (clearing on cleanup ✅ done) | medium (paste OTP/URL) | medium (the WDA pasteboard is sometimes finicky) | the Android `/clipboard` route |
| **Faster text entry** | per-key WDA `/wda/keys` ~0.5 s | medium (UX) | medium | — |
| **Remote access (analog of remote-adb)** → a remote-WDA/Appium tunnel | none | high (automation) | high | Android remote-debug + per-user keys; intertwines with the grid (Gap #2) |

(iOS accessibility audit — ✅ done, pending tests; see "Done".)

**Deliberately skip on iOS** (iOS does not offer this without a jailbreak, it is
not a gap): wifi/bluetooth toggle, shell/files/forward, camera injection, reboot,
screen-power.

**Known hard topic (not now):** H.264 video instead of MJPEG. CoreMediaIO video
re-enumerates USB and breaks the WDA tunnel. Touch it only when MJPEG fps starts
to actually get in the way.

---

## Gap #2 — net-new / enhancements for BOTH platforms (from the market)

### Cheap wins (build on what we have)

1. **Extending crash capture** (base + native crashes + UI preview ✅ done —
   see "Done"). What remains: `dumpsys dropbox` as a second safety net when
   logcat was off, and hardening the `ios crash cp` syntax after verification on a phone.
2. **SMS/OTP reader (Android)** — ✅ done (pending tests), see "Done". Full
   value only with the automation grid (#11): programmatic OTP reading in CI (in
   manual testing the alternative is simply opening the Messages app via the preview).
3. **Safe app data reset** (Android): `pm clear <pkg>` →
   `pm reset-permissions` → cleaning up AccountManager accounts and `/sdcard`; a
   reinstall to be sure. We have post-session cleanup, but an app installed before
   the session keeps its device binding; `pm clear` wipes Keystore keys → forces
   re-registration (desirable between testers). `ANDROID_ID`/SSAID survives — a
   full fingerprint reset is a reinstall or separate Android users.
4. **Interactive UI inspector (tap-to-inspect).** The `packages/uidump` daemon
   already maintains a fast `UiAutomation` tree; overlay `bounds` rectangles on the
   scrcpy canvas. iOS: the tree from `WDA /source` (note: ~6 s latency). Limits: `FLAG_SECURE`.

### Medium bets

5. **Synchronized session replay (video + action log).** We already have both the
   MP4 recording and the action log (NDJSON with timestamps) — but separately.
   Combine them into one player: video + an event timeline (tap/swipe/press/text),
   clicking an event scrubs the film. Raw artifacts → a ready, shareable bug repro.
   Purely frontend over what we already produce. Limit: FLAG_SECURE blacks out
   frames, but the action trace remains.
6. **Performance overlay.** `dumpsys gfxinfo <pkg> framestats` (FPS/jank),
   `meminfo`, `top`, `netstats` sampled at ~1 Hz into a chart. We have health
   (battery/temp/memory); this adds runtime metrics that catch regressions.
   HeadSpin builds a whole premium category out of this (130+ KPIs). iOS is harder (instruments).
7. **Locale / language / timezone / font switcher** (Android). Per-app
   `cmd locale set-app-locales <pkg> --locales <bcp47>` (Android 13+), timezone,
   `font_scale`, `wm density`. Apps sensitive to currency/date formats.
8. **Visual regression / screenshot-diff.** We have screenshots; add a baseline +
   perceptual diff. More of an automation feature than a manual-farm one.
9. **MCP server over the control API** — an AI agent (Claude Code/Cursor) drives a
   real device and writes tests. The dominant 2025-26 trend (KaneAI, Maestro MCP,
   appium-mcp, Mobile MCP). Cheap on the existing REST (acquire/input/inspector/
   screenshot already exist), and it plays directly to our edge: "an agent tests on
   a real phone that passes RASP". Strategically high value for low-to-medium effort.

### Strategic bets (larger effort, the biggest long-term value)

10. **Network condition simulation — on the link, not on the phone.** A feature
   all the commercial players have and we do not. Without root, `tc`/`iptables` on
   the phone will not work, and a proxy is blocked by a hardened app's pinning. The
   right approach: `tc netem` / Network Link Conditioner on the phone's uplink
   (host/AP) — real latency/loss/bandwidth, **invisible to RASP, works on any app**
   (the only networking that works against a hardened app). iOS has NLC (device-wide).
   A "right now" version: offline/Wi-Fi/data via `svc wifi|data` (Android, we have it).
11. **A hosted Appium/WebDriver endpoint + REST for allocating/releasing devices
   for CI.** Automation is the main reason organizations buy farms, and the biggest
   paid differentiator (BrowserStack/Sauce/LambdaTest sell a grid + orchestration).
   We have the foundation (remote ADB + per-user keys → Appium/UiAutomator2/
   Espresso/Maestro over ADB work; the `deviceQueue` table exists without a route);
   what is missing is a managed grid and programmatic allocation. For iOS it
   requires a remote-WDA tunnel (parity from Gap #1). It unlocks scale beyond manual
   testing; only after that does a test-observability dashboard (flaky, Quality
   Gates) make sense.

## What we deliberately do not do

- **Biometrics injection** — impossible on a real phone without root (TEE/
  Secure Enclave). Automate the PIN fallback.
- **Pinning MITM / HAR of a hardened app** — see "the honest envelope". No
  competitor does this on a clean device.
- **Mock GPS for sensitive apps** — detectable, blocked. OK for consumer apps.
- **Rooting / jailbreak** — kills the edge.

## To analyze (Android remote debug — next step)

The result of analyzing the remote-adb track; requires a decision/measurement, not urgent:
- **`acquire-any` for debugging** — `POST /devices/acquire-any` `{model?,sdk?,abi?,pool?, remoteDebug:true}`: "give me any free phone for debugging", returns a session + `adb connect`. To reuse: the visibility condition, bookings, the atomic lock from `/:serial/control` — after extracting the takeover logic into `services/allocation.service.ts`. No queue (no free device = 409); the `device_queue` table stays unused.
- **`features=` in the bridge's CNXN banner** — today the bridge offers legacy `shell:` (no `shell_v2`): install takes the slower path, no exit codes/stderr. Overriding adbkit's `_deviceId()` with values from `host-serial:<serial>:features` would give `shell_v2`/streaming install/`abb_exec` → faster deploy from Android Studio. Plus `-s <serial>` on `pkill -f app_process` in `index.ts` (today, without `-s`, it touches other processes on a shared host).
- **WebView inspection via `chrome://inspect` (HTTP/WS without MITM)** — when an app has `setWebContentsDebuggingEnabled(true)` (debug builds; not a production release), DevTools over the remote-adb bridge shows the WebView's HTTP traffic and WebSocket frames **at the application level, already past TLS** — so pinning does not get in the way and no CA is needed. To analyze: whether the bridge carries the `localabstract:webview_devtools_remote_<pid>` socket (it should — it is a plain `adb forward`), ergonomics (expose a ready DevTools URL / "open WebView inspection" instead of a manual `chrome://inspect`), and limits (applies only to WebView, not native OkHttp; depends on the WebView being debuggable). A complement to logcat (the app's own network logs) — see also `docs/en/android-remote-debug.md`.

## To analyze (action log — next steps)

The `actions` log already records the hit element from the tree (Android: `package`,
`hint`, `enabled`, `bounds`, `resourceId`/`text`/`description`; iOS: `enabled`,
`bounds`, `name`/`text`). A fuller picture of *what* I click is there — three
"for the future", non-urgent things remain:

- **In-app log view (a readable timeline of taps).** Today `actions` is only
  downloaded as NDJSON (`Artifacts.tsx` → `.jsonl`), there is no viewer. Value:
  a timeline/table "time → action → element (name/package/screen)" directly in MDF,
  instead of the raw file. To reuse: a preview modal like for crashes (`Artifacts.tsx`),
  an NDJSON parser on the web side. It joins the action with the enrichment line by `id`.
- **A fuller picture of the GESTURE (not just the element).** Android today drops `move`
  (`recorder.ts` → `zeSterowania`), so a swipe looks like down+up with no direction,
  and a long press is not distinguished (iOS already marks it `longPress`). To do:
  gesture classification (tap / long-press / swipe + direction/distance / double-tap)
  consistently on both platforms, with time and distance thresholds. This is "what I did",
  a complement to "what I clicked".
- **iOS recording test harness.** `provider-ios/src/recording.ts` has no
  tests, and element naming (`nazwij`) is `void`-async with no handle to
  `await` — a deterministic unit test (injected tree → assertion of the
  `bounds`/`enabled`/redaction fields) requires a small refactor so you can wait
  for the line to be appended before `stopRecording`. Today iOS is covered by
  typecheck + logic parity with the Android `namer`/`recorder`.

## To start with (the most value per unit of effort)

**Done — awaiting hardware testing** (see "Done"): iOS stream security, iOS
session cleanup, iOS long press, **iOS accessibility audit**, **crash/ANR capture**.
First confirm them on the farm, then close out the rest.

**Quick wins (remaining):** SMS/OTP reader (Android), live drag on iOS
(requires work in the agent), extending crash capture (#1: native crashes, iOS hardening).

**Strategic bets (weeks):** network simulation on the link (#10), MCP server
(#9 — the highest ratio of strategic value to effort), Appium grid + device
allocation (#11) with a remote-WDA tunnel for iOS.
