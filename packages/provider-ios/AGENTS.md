# AGENTS.md — @mdf/provider-ios

The **iOS** provider: the counterpart of the Android one, for iPhones/iPads. A
**separate, independent module** — deliberately kept apart from `@mdf/provider`
so the Android path (scrcpy, sessions, tabs) stays untouched. Shared context
(Redis, sessions, RBAC, per-provider routing) is in the **root `AGENTS.md`**;
ops/configuration in this package's **`README.md`**; the plan and platform
realities in **`notes/en/ios-support.md`**; the WDA fork and input protocol in
**`packages/ios-agent`**.

## Ground rule

**The iOS provider must run on a Mac with the phones physically attached** (USB +
Xcode + go-ios) — it can't be moved to a remote server. The server (`@mdf/server`)
stays remote. `mac-dev.local` is the dev/verification machine; the target is a
dedicated Mac (see `notes/en/ios-support.md`). **Android untouched** — all
integration changes are additive with a fallback.

## How it works (from the phone to the browser)

1. **Discovery + registration** — go-ios `list`/`info` → publish to the shared
   Redis (`mdf:device:*`) with `platform:'ios'` and `apiBaseUrl`; the phone lands
   in **the same pool** as the Androids. The server routes commands by
   `apiBaseUrl` (`device-subscriber.ts` → `providerBaseFor(serial)`, env fallback).
2. **Preview — MJPEG by default.** WDA serves MJPEG (`:9100`, raised to 30 fps via
   appium/settings), the provider proxies it at `/devices/:serial/mjpeg`, and
   `web/IosControl.tsx` shows it in a plain `<img src=streamUrl>`. The phone's own
   H.264 over USB (CoreMediaIO, like Vysor) is **opt-in** with `IOS_VIDEO=1`:
   higher fps, but its frame pacing stutters on some setups (details in
   `notes/en/ios-preview-cmio.md`); the front falls back to MJPEG when it produces no
   frames. **Recording** also uses MJPEG: `/record/start` runs
   `ffmpeg -f mjpeg -i <mjpeg> -c:v libx264` → MP4, `/record/stop` finishes it with
   SIGINT and returns the file. Needs **ffmpeg** on the Mac (`brew install ffmpeg`).
3. **Input — WDA W3C `/actions`.** Taps and swipes go through WDA's `/actions`
   (`wdaPointer`), which actuates reliably on iOS 18 and iOS 27 alike. The custom
   thin FastInput channel from the fork (`packages/ios-agent`, `FBFastInputServer`,
   via `iproxy` and `thin-input-client.ts`) is an unverified v0 that doesn't reach
   the UI reliably — today it serves only as the second layer of the health check.
4. **Server control** — a separate module `packages/server/src/routes/ios.ts`
   (`/api/v1/ios/…`): `acquire`/`release` sessions + an ownership guard (as with
   Android: 404 when missing, admin bypasses, otherwise 403), forwarded to the
   provider.

## Provider HTTP API (`:27905`)

- `POST /devices/:serial/{tap,swipe,input,button}` → WDA
- `GET  /devices/:serial/mjpeg` → preview proxy
- `GET  /healthz` → supervision (the farm supervisor polls every ~10 s)

## WDA lifecycle + zero-touch

The provider **supervises** WDA per phone by itself (`watchdog`/`ensureWorker`):

- **go-ios userspace tunnel, WITHOUT root** (`ENABLE_GO_IOS_AGENT=user`,
  `ios tunnel start --userspace`) — disproves an earlier assumption about
  RemoteXPC/root.
- **`iproxy` forwards** — device-side ports are fixed (WDA 8100, FastInput 8300,
  MJPEG 9100); on the host there's a **persistent per-udid offset**
  (`~/.mdf-ios-ports.json`), so plugging/unplugging a phone doesn't shift the
  others' ports.
- **Two-layer health** — WDA `/status` **and** the FastInput channel; a boot grace
  (`STARTUP_PERIOD`) + a threshold of 2 consecutive failures, so WDA isn't killed
  while starting.
- **Launcher** — `isWdaInstalled` decides: runner present → lightweight
  `ios runwda` (~38 MB); **no runner → `xcodebuild test`** (build+install+run), and
  later restarts use runwda. **Auto-install needs `WDA_TEAM`** (signing). This is
  the "zero-touch new phone": after physical preparation (Developer Mode + trusted
  cert — the only manual steps) the provider installs and starts WDA itself.

## Pitfalls

- **With an empty `WDA_TEAM` zero-touch won't run** — the provider logs "WDA_TEAM
  not set" and skips installation. There is no default team; set `WDA_TEAM` in the
  root `.env` (gitignored) and add `provider-ios` to `MDF_SERVICES`.
- **`isWdaInstalled` is conservative on error** (tunnel/RSD) — it assumes the
  runner **is** there, so as not to start a heavy xcodebuild needlessly; a new
  phone gets here in the next cycle with a working tunnel.
- **`ios apps` (and most of go-ios on iOS 17+) needs the tunnel** — the lifecycle
  loop brings it up before the check, but this is a source of false "WDA missing"
  results during a tunnel hiccup.
- **Leftover WDA after `ios uninstall`** — the device-side process lives on for a
  moment and can satisfy `waitForWda` before a fresh install (a test artifact, not
  production).
- **Auto-Lock = Never** on the phone — otherwise WDA dies when the screen sleeps.
- **Memory/scale**: `runwda` ≈ 38 MB/phone (vs ~103 MB for `xcodebuild`); the limit
  is USB/hubs and tunnels, not RAM (`notes/en/ios-support.md`, "Gęstość").

## Running / tests

```bash
pnpm --filter @mdf/provider-ios build && node packages/provider-ios/dist/index.js
WDA_TEAM=<team> ENABLE_GO_IOS_AGENT=user node packages/provider-ios/dist/index.js  # with zero-touch
MDF_SERVICES="server provider-ios" ./ops/farm.sh restart                           # as a farm service
```
