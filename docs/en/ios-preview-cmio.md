# iPhone preview via CoreMediaIO (like Vysor) — measurements

**English** · [Polski](../pl/ios-preview-cmio.md)

Measurements from 2026-11-07, iPhone 17 / iOS 26, Mac running macOS 26, USB cable.
Tool: `packages/provider-ios/native/ios-video-probe` (a probe, not part of the farm).
Background: the "iPhone Vysor preview speed" report — Vysor on a Mac grabs the image
this way and installs nothing on the phone.

## Results

| | fps in motion | transfer | format |
|---|---|---|---|
| WDA MJPEG (current preview, set to 30 fps, quality 35) | **14** | 2.5 MB/s | JPEG ~180 kB/frame |
| CMIO (`AVCaptureVideoDataOutput`, `videoSettings = [:]`) | **43–60** | 0.7–1.2 MB/s | H.264 (`avc1`) from the phone, 1206×2622 |

- The phone hands over ready, hardware-encoded H.264 — it can be sent to the
  browser (WebCodecs) without re-encoding. Keyframe ~every 0.5–1 s.
- 2 minutes of continuous capture: 59.5 fps, 1 dropped frame.
- First frame 0.6–1.6 s after start. No TCC camera consent in this test.

## Pitfall: USB configuration switch

Both starting **and** stopping capture switch the iPhone's USB configuration (the
hidden QuickTime configuration). The phone "detaches and reattaches":

- the go-ios tunnel gets a new port, and the tunnel agent can leave a dead entry
  (port reported, nothing listening),
- `ios runwda` loses testmanagerd → WDA crashes about 10–20 s later,
- the provider brings WDA back up on its own, but with a backoff (90 s, growing
  to 15 min), and with a dead tunnel it doesn't bring it up at all — killing the
  tunnel agent and restarting `provider-ios` helped.

When capture starts **before** WDA and runs uninterrupted, the two work together
(verified: 2 min, taps through WDA went through).

## Conclusions for the implementation

1. CMIO capture must start when the phone is connected, before WDA, and run the
   whole time (not per session/viewer) — otherwise every viewer breaks control.
2. The provider must check the tunnel's health (whether the reported port is
   listening), not just whether the agent is alive, and after a USB switch
   restart the tunnel and WDA right away.
3. The audio helper (`ios-audio-capture`) also adds a video output — same effect.
   Audio and video should come from a single, continuously running session.
4. To check: the status bar demo mode (9:41) during capture, behavior after
   locking the phone and rotation.

## Mac sleep (found overnight on November 7–8)

The Mac was going to sleep from 23:05 and waking briefly every ~16 min
(`pmset -g log`). Every wake broke XCTest ("lost connection to testmanagerd") and
WDA crashed — this is not the capture's fault. `ops/farm.sh` now keeps the machine
awake as long as the supervisor is running (`caffeinate -is`); `MDF_ALLOW_SLEEP=1`
allows sleep.

## VoiceOver from the keyboard and FastInput (November 8)

- Keys sent via WDA actions (including Ctrl+Option+arrow) don't control
  VoiceOver — they go to the app.
- VoiceOver gestures via WDA (a quick swipe = next element) work and the phone
  responds in ~1.5 s, but with VoiceOver on, XCTest waits ~5.8 s after each
  gesture, and WDA runs commands one at a time → at most one step per ~6 s.
- FastInput (our WDA add-on, built and installed on a trial basis): without
  VoiceOver a swipe is 0.4–0.65 s (W3C ~0.85 s), but with VoiceOver the gesture
  doesn't work at all (no confirmation, focus stays put), and the FastInput
  server itself stops responding. Reverted to WDA 9.14.6 without the add-on.

## Accessibility Inspector service (axAuditDaemon, go-ios v1.3.2)

- "Next/previous element" via the Inspector service: 16–68 ms per step
  (WDA with VoiceOver: ~5800 ms), with a ready description that VoiceOver reads
  (e.g. "FaceTime, Frequent updates"), and an "Activate" action.
- It has its OWN focus: the VoiceOver cursor doesn't move — neither after Move,
  nor after deviceInspectorFocusOnElement / PreviewOnElement with a specific element.
- A new connection starts from the first element — navigation requires a
  persistent connection (one process per phone).
