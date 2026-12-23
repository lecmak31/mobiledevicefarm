# Pre-release test plan

**English** · [Polski](../pl/test-plan.md)

Goal: before the farm reaches people, we know what is checked automatically, what
is checked manually on hardware, and which bugs are known. This document is a
checklist, not an essay — at each release, go through the "Release checklist" and
update "Known bugs".

## 1. Scope

In scope: the server (`/api/v1`, RBAC, visibility, bookings, settings), the web
UI (all screens from `packages/web/src/App.tsx`), the Android control screen
(`DeviceControl.tsx`) and iOS (`IosControl.tsx`), the Android provider and the
iOS provider as far as what is visible in the UI.

Out of scope: performance with many phones, network security beyond RBAC (TLS,
certificates — `docs/en/https.md`), the `packages/agent` APK and the `packages/uidump`
daemon (checked manually on hardware when changed).

Test levels:

| level | where | how to run | what it gives |
|---|---|---|---|
| unit | `packages/*/tests` (Vitest, jsdom for web) | `pnpm test` (part of `pnpm check`) | server and provider logic, screens in isolation |
| E2E API | `packages/e2e` | `pnpm e2e` | permissions, visibility, transfers — real HTTP |
| GUI | `packages/gui-tests` (Playwright, Chrome) | `pnpm test:gui` | screens against a live farm, roles, i18n, layout |
| manual | this document, §5 | a person at the rack | live preview, restart, USB, WDA |

## 2. Feature inventory by risk

Risk: **H** — leak of someone else's data, loss of a session/work, a locked-up
farm; **M** — the feature does not work, but there is a workaround; **L** —
cosmetic. Coverage columns: U = unit, E = `packages/e2e`, G = new GUI, R = manual.

### Screens (routes from `App.tsx`)

| screen / route | risk | U | E | G | notes |
|---|---|---|---|---|---|
| Login `/login` (registration, password reset) | H | ✓ `auth`, `signup`, `password-reset`, `dashboard-login` | ✓ `sciezki` | ✓ `auth` | reset by code only U |
| Forced password change `/change-password` | H | ✓ `change-password`, `user-password` | ✓ | ✓ `auth` | |
| Device list `/` (filters, search, offline, retired, rename) | H | ✓ `device-list`, `devices`, `device-visibility` | ✓ `widocznosc`, `interfejs` | ✓ `device-list` | rename (✎) only U |
| Android control `/devices/:serial` | H | ✓ `device-control`, `device-session-guard` | ✓ takeover/release | ✓ (mock) | preview, acquire, restart — R |
| Preview window `/devices/:serial/screen` | M | ✓ `device-screen` | — | — | R |
| iOS control `/ios/:serial` | H | ✓ `ios-control`, `ios-session` | — | ✓ (mock) | MJPEG preview, WDA — R |
| Dashboard `/dashboard` | M | ✓ `analytics`, `device-alerts` | ✓ (ranking) | ✓ `dashboard` | |
| Bookings `/bookings` (calendar, series) | H | ✓ `bookings`, `booking-calendar`, `recurrence` | ✓ | ✓ `bookings` | recurring series only U |
| Users `/admin/users` | H | ✓ `admin-users`, `admin-routes`, `user-delete` | ✓ | ✓ `admin` | |
| Teams `/admin/teams` | M | ✓ `admin-teams` | ✓ `przeniesienia` | ✓ `admin` | |
| Pools `/admin/pools` | H | ✓ `admin-pools` | ✓ `przeniesienia` | ✓ `admin` | |
| ADB keys `/settings/adb-keys` | M | ✓ `adb-keys` | — | ✓ `tokens-adb-keys` | remote ADB — R |
| Artifacts `/artifacts` | H | ✓ `artifacts` | ✓ `widocznosc` | ✓ `artifacts` | downloading a real file — R |
| API tokens `/settings/tokens` | H | ✓ `tokens` | — | ✓ `tokens-adb-keys` | |
| Audit log `/audit` | M | ✓ `audit` | — | ✓ `admin-logs-settings` | |
| Feedback `/feedback` | L | ✓ `feedback` | — | ✓ `admin-logs-settings` | |
| Farm settings `/settings/farm` | H | ✓ `settings`, `farm-settings` | — | ✓ `admin-logs-settings` | hiding tabs only U |
| Navigation bar, language, theme | M | ✓ `nav-items`, `motyw` | ✓ `interfejs` | ✓ `layout`, `i18n` | |

### Android screen tabs (`DeviceControl.tsx`)

| tab | risk | U | G (mock) | R (hardware) |
|---|---|---|---|---|
| Tools (keys, text, URL, clipboard, screenshot, recording, rotation, screen, panels, **restart**) | H | ✓ | renders; we do not click actions | every action, restart with a countdown |
| Device (battery, memory, network, Wi-Fi/BT, label) | M | ✓ | error state | data from the phone, editing name/tags |
| Files | M | — | renders | browsing, download, upload |
| Apps (launch, uninstall, upload APK) | H | — | renders | APK install, post-session cleanup |
| Accessibility (TalkBack, font, contrast…) | M | ✓ `accessibility-restore` | ✓ (B5 fixed) | every setting + restore after the session |
| Audit (automatic screen check) | M | ✓ `a11y-audit` | renders | results in English in the EN UI (§6/1) |
| Shell | H | — | renders | a command, an entry in the log |
| Logcat | M | ✓ `logcat-capture` | renders | live reading |
| Remote debugging (ADB, port forwards) | M | ✓ `remote-debug-activity` | renders | `adb connect` from a laptop |
| SMS (when enabled in settings) | M | ✓ `sim` | — | reading the code from the SIM card |

### iOS screen tabs (`IosControl.tsx`)

| tab | risk | U | G (mock) | R (hardware) |
|---|---|---|---|---|
| Tools (Home, volume, lock, rotation, screenshot, recording, panels, URL, text) | H | ✓ `wda-command` | renders | every action |
| Device | M | ✓ `device-info` | error state | data from the phone |
| Apps (.ipa) | H | ✓ `protected-apps` | renders | install/uninstall |
| Accessibility (VoiceOver, audio, audit) | M | ✓ `accessibility`, `ios-accessibility` | renders | VoiceOver state (§6/3), audio |
| Logs (live syslog) | L | — | renders | Start/Stop |
| Inspector (UI tree) | M | ✓ `wda-readiness` | renders | "Refresh tree" (§6/2) |

## 3. GUI suite (`packages/gui-tests`)

Details in `packages/gui-tests/README.md`. In short:

- 83 tests in 12 files + 2 `@hardware` tests (off by default).
- Its own `e2e-gui-*` accounts for the admin, team-lead, tester, viewer roles
  (without `ADMIN_PASSWORD` from `.env`), `E2E-GUI-*` device mocks, cleanup before
  and after. Real phones are not touched.
- Roles: for each screen we check what admin/tester/viewer sees; someone else's
  phone is a **404, not 403** (screen: "Device not found").
- i18n: on every visited screen, the EN UI has no Polish interface text
  (values from `pl.ts`) and no Polish words outside user data; in PL the control
  screen must not have hardcoded English.
- Layout: the navigation bar at 1024/1280/1440/1600/1920 px — nothing is cut off,
  and tabs that do not fit are available under "More ▾".
- Known bugs are marked with `knownBug()` (`test.fail`): they count as passing
  while the bug exists, and after a fix they fail the run — that is when you remove
  the marker. `GUI_SHOW_KNOWN=1` shows their real reasons.

Mock limitation: the provider does not handle `E2E-GUI-*` serials, so the preview
does not stream, and provider-dependent tabs show error/empty states. This checks
the screen shell, roles, and error handling — not the actual work on the phone.

## 4. Release checklist

All steps on the release branch, with a clean working tree.

| # | step | command | criterion |
|---|---|---|---|
| 1 | quality gate | `pnpm check` | zero errors (lint, typecheck, build, `db:drift`, unit tests) |
| 2 | deploy to the test farm | `./ops/install.sh` (or build + `./ops/farm.sh restart`) | `curl :28001/healthz` → `status: ok`, `commit` = the release commit (§6/9) |
| 3 | iOS provider from current code | restart `provider-ios` from this repo | on the dashboard one `ios-…` provider with the release version, no "orphans" |
| 4 | E2E API | `pnpm e2e` | all green (138 tests; its own accounts, scenarios: `docs/en/e2e-scenarios.md`) |
| 5 | GUI on the built UI | `GUI_BASE_URL=http://localhost:28001 pnpm test:gui` | 0 failed; the known-fail count does not grow |
| 6 | GUI on dev (optional) | `pnpm test:gui` (Vite on 28000) | same as above |
| 7 | manual tests on hardware | §5 | every item checked off on ≥1 Android and ≥1 iPhone |
| 8 | `@hardware` tests (when the rack is free) | `GUI_HARDWARE=1 GUI_ANDROID_SERIAL=… GUI_IOS_SERIAL=… pnpm test:gui -- --grep @hardware` | green |
| 9 | review of known bugs | §6 | no open bug with risk H without a "ship anyway" decision |
| 10 | CHANGELOG | `./ops/release.sh minor` | the impact description rewritten by a human |

A release is blocked by: a red step 1–5, a failed §5 item with risk H, a new
known-fail without an entry in §6.

## 5. Manual tests on hardware

Performed by a person at the rack, after confirming that no one is working on the
given phone. Each item: Android (at least one phone) and iPhone, where applicable.

**Android**

- [ ] Takeover from the list → "Streaming" preview in < 5 s, touch/scrolling/keyboard work.
- [ ] "Separate window" — preview in a separate window, closing it does not release the phone.
- [ ] Audio from the phone (Sound: on), TalkBack with sound.
- [ ] Screenshot and recording (start/stop → MP4 file).
- [ ] APK install (drag and drop and from the Apps tab); after release the app is uninstalled (cleanup).
- [ ] **Restart** from the Tools tab (System mode): a "Rebooting…" overlay, the session does NOT end, the preview returns on a new port (§6/6).
- [ ] **Unplugging USB** during a session: a "Device disconnected" overlay, return to the list after 15 s, the phone released; after reconnecting it comes back as online.
- [ ] adb hang/loss (e.g. disabling debugging): "Connection lost", a 60 s countdown.
- [ ] Inactivity: a "Session about to expire" dialog 2 min before the end, "Stay" extends it.
- [ ] Accessibility audit in EN — results in English (§6/1), in PL in Polish; "Check at 200% font" restores the font.
- [ ] Accessibility settings return to their pre-session state after release.
- [ ] Remote ADB: a key added, `adb connect` from a laptop works, after release the port is closed.
- [ ] Logcat collected during the session appears in Artifacts and can be downloaded.
- [ ] A booking starting during someone else's session takes the phone away (with a "will be released on…" warning).

**iOS**

- [ ] Takeover → MJPEG preview, touch, swipes, long press, keyboard.
- [ ] Home/volume/lock buttons, rotation, Control Center/Notifications.
- [ ] Inspector → "Refresh tree" returns the tree (up to ~11 s on a busy screen), without "Action failed" (§6/2).
- [ ] Accessibility → VoiceOver state read, toggling works and reverts after the session (§6/3).
- [ ] Audio on the laptop (VoiceOver is audible).
- [ ] .ipa install, syslog logs Start/Stop, screen recording.
- [ ] Unplugging USB: the phone disappears from the farm / goes offline (§6/7 — no `removed`).
- [ ] WDA: a fresh phone without WDA → zero-touch install (requires `WDA_TEAM`).

**Common**

- [ ] HTTPS from another computer on the network (`docs/en/https.md`) — preview works (WebCodecs).
- [ ] Two windows/two people: takeover in the second window → the first shows "taken over elsewhere".
- [ ] An admin forces the release of someone else's phone from the list — the user's view disconnects.

## 6. Known bugs

### Reported earlier

| # | description | status |
|---|---|---|
| 1 | Android accessibility audit results in Polish in the EN UI | **fixed in code** — the UI composes sentences from `rule` + `params`; to be confirmed on hardware (§5) |
| 2 | iOS Inspector "Refresh tree" → "Action failed" | **fixed and deployed (2026-11-07)**: the cause was an old second provider-ios instance (stopped) and an 8 s timeout against WDA `/source` ~11 s — now a 30 s timeout and a 504 `source_timeout` |
| 3 | iOS Accessibility: "Could not read the VoiceOver state" | **cause removed** — the old provider-ios instance was overwriting the iPhone's routing; to be confirmed on hardware |
| 4 | Navigation bar cut off below ~1500 px | **fixed** — the "More ▾" menu; guarded by `layout.spec.ts` |
| 5 | Connection-state race in `device-subscriber` | **fixed** — transitions serialized per serial number |
| 6 | Restart from the UI could end the session | **fixed** — the countdown in DeviceControl waits for the restart |
| 7 | The iOS provider never publishes a `removed` transition | **open** — an unplugged iPhone looks like "offline", not "gone from USB" |
| 8 | A stale `ADMIN_PASSWORD` in `.env` breaks `pnpm e2e` | **fixed** — `e2e` creates its own accounts like the GUI suite (the password in `.env` is still stale, but nothing depends on it anymore) |
| 9 | A running farm serves an old build | **deployed (2026-11-07)** — `MDF_SERVICES="server provider provider-ios" ./ops/install.sh`; without this variable `farm.sh` skips provider-ios |

### Found by the GUI suite

All fixed and deployed 2026-11-07; the `knownBug()` markers removed, so these
tests now guard the fixes with ordinary assertions.

| # | risk | description | test | status |
|---|---|---|---|---|
| B1 | **H** | `GET /alerts` returns all farm alerts with no visibility scope — a tester sees serials and models of phones from quarantine and others' pools in "Needs attention" on the dashboard | `dashboard.spec.ts` | fixed |
| B2 | M | Server error messages are in Polish and the screen shows them verbatim in EN: bookings („Nie można rezerwować terminu w przeszłości", „Urządzenie jest już zarezerwowane…"), duplicate account name („Ta nazwa jest już zajęta"), duplicate ADB key („Ten klucz jest już dodany"), also the iOS and settings routes | `bookings`, `admin`, `tokens-adb-keys` | fixed |
| B3 | M | A viewer on the Android screen gets the Tools panel (Reboot, Power…) under the only "Device" tab — the tab state defaults to `tools` and is not reset; every button ends in 403 | `device-control-android.spec.ts` | fixed |
| B4 | M | The admin screens (`/admin/users`, teams, pools, audit, feedback) have no route guard — a tester typing the address gets the "Add user" form (the API responds 403) | `admin.spec.ts` | fixed |
| B5 | M | The Accessibility tab (Android), on a failed settings read, hangs on "Loading…" with no message and no retry | `device-control-android.spec.ts` | fixed |
| B6 | M | A short base64 string as an ADB key (e.g. "this is not a key") → `RangeError` in `parseAdbPublicKey` → HTTP 500, "Internal Server Error" on screen | `tokens-adb-keys.spec.ts` | fixed |
| B7 | M | The booking form shown to a viewer who cannot book (`device:control`) — they only find out after submitting | `bookings.spec.ts` | fixed |
| B8 | L | Dashboard: "By Android version" and "Top devices" label iOS versions as "Android 17.5" | `dashboard.spec.ts` | fixed |
| B9 | L | Hardcoded English in the Files, Shell, Logcat, Remote debugging tabs ("Upload", "Empty directory", "Type a command…", "50 lines", "Remote ADB Connection", "Port Forward") — they stay in English in the PL UI | `i18n.spec.ts` | fixed |

Observations without a separate test (to be assessed):

- The audit log shows the raw key `user.password.reset-code` in the "Event type" filter (no translation).
- The Files/Apps tabs show a provider error as "Empty directory" / "No apps found" — the user cannot tell empty from broken; the Device tab on an error also hides label editing.
- The iOS screen for a viewer is just a "You do not have permission…" message with no phone data (Android shows a read-only view).
- The `admin` role has Deactivate/Set password/Delete buttons on the `super-admin` account in `/admin/users` — check whether the API allows it.
- The forced password-change text talks about "the password from the deployment config" even for accounts created by an admin with a temporary password.
- In dev mode (React StrictMode) the booking form can, after loading, reset the selected device to the first in the list (double loading with a stale `serial` closure); unlikely in production.
- Right after loading, the navigation bar sticks out for a moment (~40 px) before the "More" menu recalculates.
- Expanding a pool on `/admin/pools` is a clickable `div` (no keyboard), and the team selector in the new-pool form has no label.
- The first visit to the dev UI once threw "useI18n must be used within I18nProvider" (blank page); it did not recur after a refresh — probably a Vite reload after a dependency change.
