# MobileDeviceFarm

**English** · [Polski](README.pl.md)

> [!WARNING]
> **Work in progress.** The project is under active development: features,
> APIs and the database schema may still change between versions, and some
> features have not yet been verified on real hardware.

A phone farm: screen mirroring and control from the browser, device assignment
to teams, bookings, usage log and session artifacts.

![Live preview and control of an Android phone from the browser](docs/img/demo.gif)

<sub>Higher quality recording: [docs/img/demo.mp4](docs/img/demo.mp4)</sub>

## What it does

- **Screen mirroring and control from the browser** - Android via `scrcpy`
  (H.264/WebCodecs), iOS via WebDriverAgent (MJPEG). Touch, keyboard, hardware
  buttons, rotation, clipboard.
- **Fleet and access** - device list with filters, a dashboard with fleet
  status, device pools, teams, accounts and roles (RBAC), API tokens for scripts.
- **Bookings** of devices over time, with a session length limit.
- **Session artifacts** - logcat, crashes (crash/ANR) and an action log
  ("what was tapped", with the element resolved from the UI tree).
- **Remote ADB for developers** - `adb connect` to a farm device (shell,
  install, JDWP/IDE debugger) with no physical cable.
- **Accessibility audit** of the screen (Android and iOS) and an **SMS/OTP
  reader** (optional).
- **Password reset** at login - by an admin-issued code or by email.
- **Audit log**, health alerts (battery, temperature, offline) and USB
  connection diagnostics.

## Screenshots

### Farm

| | |
|---|---|
| ![Device list](docs/img/devices.webp) **Devices** - status, platform and OS filters | ![Dashboard](docs/img/dashboard.webp) **Dashboard** - fleet health, usage, alerts |
| ![Bookings](docs/img/bookings.webp) **Bookings** - reserve a device on a timeline | ![Session artifacts](docs/img/artifacts.webp) **Artifacts** - logcat and crashes from each session |

### Android phone

| | |
|---|---|
| ![Tools](docs/img/android-tools.webp) **Tools** - keys, URL, text, screenshot, screen recording, clipboard | ![Device](docs/img/android-device.webp) **Device** - battery, memory, storage, network |
| ![Accessibility](docs/img/android-accessibility.webp) **Accessibility** - TalkBack, font and display size, colour correction | ![Shell](docs/img/android-shell.webp) **Shell** - `adb shell` from the browser |
| ![Logcat](docs/img/android-logcat.webp) **Logcat** - live log with levels highlighted | ![Remote debug](docs/img/android-remote-debug.webp) **Remote debug** - `adb connect`, port forwarding |

### iPhone

| | |
|---|---|
| ![iOS tools](docs/img/ios-tools.webp) **Tools** - buttons, Control Center, screenshot, recording | ![iOS device](docs/img/ios-device.webp) **Device** - battery, storage, hardware |
| ![iOS logs](docs/img/ios-logs.webp) **Logs** - live syslog | ![Login](docs/img/login.webp) **Sign in** |

## Platform support

- **Android** - full, "over the cable": the provider uses `adb` + `scrcpy`.
  Runs on Linux and macOS.
- **iOS** - a separate provider; requires **macOS + Xcode + WebDriverAgent**
  (launched via `go-ios`). Controls physical iPhones. Setup:
  [docs/en/ios-setup.md](docs/en/ios-setup.md) (step-by-step) · design:
  [docs/en/wsparcie-ios.md](docs/en/wsparcie-ios.md).

## Architecture

Monorepo (pnpm + Turbo, TypeScript/ESM). The server also serves the UI, so
day to day it is one port and one service.

| Package | Role | Stack |
|---|---|---|
| `server` | API + UI host, auth/RBAC, database | Fastify, PostgreSQL (Drizzle), Redis, JWT (argon2) |
| `web` | the UI | React, Vite, Tailwind |
| `provider` | Android phone handling | `adb`, `scrcpy` |
| `provider-ios` | iPhone handling | `go-ios`, WebDriverAgent (macOS) |
| `agent` | on-device app (restarts `adbd`) | Android instrumentation |
| `uidump` | fast UI tree dump | UiAutomation |
| `shared` | shared schemas and helpers | TypeScript |
| `e2e` | end-to-end scenarios | - |

## Install on a new machine

```bash
git clone <repository-url> mobiledevicefarm
cd mobiledevicefarm
./ops/install.sh
```

The script checks requirements, brings up Postgres and Redis, creates `.env`
with a random secret and admin password, builds the app, runs migrations and
starts the farm under a supervisor. Re-running is safe: it does not touch an
existing `.env`, does not wipe the database - and updating is
`git pull && ./ops/install.sh`.

Required on the machine: **Node** (version in `.nvmrc`), **pnpm**, **adb**
(Android platform-tools) and **Docker** (Postgres + Redis). Phones plugged in
over USB with debugging enabled.

After install the app runs at `http://localhost:28001` - the server serves the
UI, so there is one port and one less service to watch.

### Access from other computers

Usually nothing needs configuring. The phone image and the ADB bridge connect
**directly to the provider**, bypassing the server, and the provider detects
that connection's address itself - it takes its own network interface address,
skipping Docker bridges, tunnels and addresses from a failed DHCP. What it
picked and from what, it writes to the log at startup:

```
Provider address as seen by browsers
  externalHost: "10.0.0.5"  source: "detected"  candidates: ["eth0=10.0.0.5"]
```

An entry in `.env` is only needed where the truth can't be read from the
interfaces - behind NAT, when people enter by a DNS name or over a VPN, or when
the machine has several cards and the wrong one is detected:

```bash
EXTERNAL_HOST=farm.local
```

A machine with no network stays on `127.0.0.1` and says so with a warning -
then only a browser on the server itself will see the image.

**Screen preview from other devices requires https.** Browsers expose
WebCodecs only in a secure context, so over plain `http://host:port` the phone
image won't go anywhere beyond the farm machine itself. A certificate for an IP
address is issued by `ops/cert.sh <ip>`, and new people get a single address -
a page with the certificate and instructions. Full story: `docs/en/https.md`.

The firewall must also allow **28001** (UI and API), **28004 and up** (one port
per phone - the image) and **28100 and up** if the team is to use remote ADB.

## Day-to-day operation

```bash
./ops/farm.sh status              # service state and health
./ops/farm.sh logs provider       # logs
./ops/farm.sh restart             # after a config or code change
./ops/farm.sh stop                # before working with 'pnpm dev'
```

The supervisor polls `/healthz` every 10 s and restarts a service that stopped
responding - including one that lives as a process but no longer serves phones.
After a machine reboot you have to call `./ops/farm.sh start` once.

`restart` with no arguments reloads the supervisor itself too, because it is a
long-running process and wouldn't see changes in `ops/farm.sh`. With a service
name (`restart server`) it reloads only that one. In `prod` mode you also have
to rebuild first: `./ops/install.sh`.

## Working on the code

```bash
./ops/farm.sh stop                # the two modes would fight over ports
pnpm dev                          # reload on file change, UI on 28000
pnpm check                        # unit tests of all packages
pnpm e2e                          # scenarios against a running farm
```

Production mode (`./ops/farm.sh start prod`) runs the built artifact and needs
neither Vite nor reloading.

Project conventions (layout, naming, style) are in [AGENTS.md](AGENTS.md):
code and comments in English, UI and commits in Polish. Before
submitting a change, run `pnpm check` (tests) and `pnpm lint`.

## What is running

```bash
curl -s http://localhost:28001/healthz
```

The response carries the version, commit hash and build time - without it you
can't tell whether the machine runs what you just deployed.

## Releasing a new version

```bash
node ops/changelog.mjs draft   # an "## Unreleased" draft in CHANGELOG.md from the commit list
# rewrite it (in English) into a description of the effects, then: git commit -am "docs: changelog"
./ops/release.sh minor         # or patch / major
git push && git push origin v0.6.0
```

The description is written **before** the release: without a rewritten entry
`release.sh` refuses (and inserts the draft if there is none). The tag's message
is that entry (`git show v0.6.0`), and a pushed tag becomes a GitHub Release
with the same text.

The script bumps the number, inserts a draft entry into
[CHANGELOG.md](CHANGELOG.md) (a raw commit list as a starting point), commits
and tags. The draft has to be rewritten: a commit list can be generated, but
the answer to "what to expect from the update" is written by a human.

Deploying and rolling back:

```bash
./ops/deploy.sh v0.5.0      # builds aside, backs up the DB, migrates, switches; reverts on its own if unhealthy
./ops/rollback.sh           # back to the previous version in seconds
```

Details, migration rules and restoring data: [docs/en/wersjonowanie.md](docs/en/wersjonowanie.md).

The farm has **one version number** - packages deploy together, so separate
numbers would always be equal. The number marks a deployment, not a contract;
the contract is carried by `/api/v1` and stays independent of the version.

The provider reports its version to the server. When they diverge - because
someone updated one phone machine and forgot another - the farm flags it as a
warning on the dashboard.

## Phone connection problems

The farm records every connection state change and counts the symptoms:

```bash
curl -s "http://localhost:28001/api/v1/audit/connection-summary?days=7" \
  -H "Authorization: Bearer <token>"
```

The distribution answers a question you can't settle by eye:

| transition | what it means | what helps |
|---|---|---|
| `device → offline` | the phone is on the bus but the transport hung | the farm tries `adb reconnect` itself |
| `device → removed` | the phone fell off the USB bus | cable, hub, port - software won't help |
| `device → unauthorized` | debugging not approved | confirm it on the phone |
| `offline → authorizing` | the RSA key handshake is in progress | wait, it's transient |
| `device → adb-tracker-lost` | the adb daemon died, i.e. all phones at once | the provider recovers itself after 5 s |

Individual events show up in the Audit log under the `device.connection` action.

**The on-device agent** ([packages/agent](packages/agent/README.md)) fixes the
case where the computer is helpless: when adb stops working, the host has no way
to send a repair command. The agent watches for silence on a file the farm
touches and restarts `adbd` itself.

**What the agent does not do.** It does not confirm the "Allow USB debugging?"
dialog by itself. That would need an accessibility service - a service with the
right to read every screen of the phone - a standing cost on every device to
save one trip to the rack once per OS update. The agent also can't tell "waiting
for the dialog" from "the cable came out" on its side, so revoking authorization
just in case could leave a phone without a key and with no remote way to restore
it. Instead the farm says plainly what's missing: a "waiting for debugging
approval" warning points at the phone's screen, not at the rack.

**Keep the host adb key with the machine.** The approval dialog comes back
mainly when the computer's key (`~/.android/adbkey`) changes - after an OS
reinstall or moving the farm to another machine, every phone will ask again.
Preserving that pair of files on migration is cheaper than walking round every
device.

**A macOS setting without which phones vanish for no reason.** On Apple Silicon
the system asks for consent on every USB re-enumeration, and with the screen
locked it blocks silently - the phone disappears despite a plugged-in cable. For
a farm machine: System Settings → Privacy & Security → "Allow accessories to
connect" → **Always**. From the farm's point of view the block looks identical
to an unplugged cable, and it's fixed with one click.

## Security

- **`AUTH_SECRET`** signs JWT tokens - `ops/install.sh` randomizes it on first
  run, and in production the server refuses to start with the default value.
  Keep it secret; changing it invalidates all sessions.
- **Behind TLS set `COOKIE_SECURE=true`** - then the session cookie won't go
  over http.
- **The SMS/OTP reader** and the **action log** are off by default and are
  enabled deliberately in Settings - they read message contents / record typed
  text (the action log can redact password fields).
- The farm is meant for a trusted network (LAN/VPN). Report vulnerabilities as
  described in [SECURITY.md](SECURITY.md).

## Documentation

English docs below; the Polish originals are in [`docs/`](docs/):

- [docs/en/https.md](docs/en/https.md) - TLS, a certificate for an IP, preview from other devices
- [docs/en/zdalny-debug-android.md](docs/en/zdalny-debug-android.md) - remote ADB for developers
- [docs/en/devtools-webview.md](docs/en/devtools-webview.md) - DevTools tab: inspect a WebView (DOM, Console, Storage) and full Chrome DevTools
- [docs/en/reset-hasla.md](docs/en/reset-hasla.md) - password reset (code + email, SMTP config)
- [docs/en/session-recording.md](docs/en/session-recording.md) - session action log ([plan](docs/en/session-recording-plan.md))
- iOS: [setup step-by-step](docs/en/ios-setup.md) · [design](docs/en/wsparcie-ios.md) · [sessions](docs/en/sesje-ios.md) · [audio/VoiceOver](docs/en/ios-audio-voiceover.md) · [moving to a dedicated Mac](docs/en/przeniesienie-ios.md)
- [docs/en/dalszy-rozwoj.md](docs/en/dalszy-rozwoj.md) - ideas for further development

## Ports

| port | for |
|---|---|
| 28001 | server: API and UI |
| 28002 | API docs (Swagger) |
| 28003 | provider (phone handling); localhost only - the server calls it |
| 27905 | iOS provider; localhost only, except the ticketed preview |
| 28004+ | image streams, one port per phone |
| 28100+ | remote ADB, one port per phone |
| 28000 | UI in development mode (Vite) |
| 28099 | certificate page, over http; comes up only with TLS |

## License

[MIT](LICENSE) © 2026 lecmak31.

Third-party components (scrcpy, adb, go-ios, WebDriverAgent, FFmpeg and others)
keep their own licenses - see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
