# AGENTS.md - @mdf/provider (Android)

The **Android** provider: one instance per machine with phones attached, the only
place in the system that touches adb. Shared context (hub+provider model, Redis,
sessions, RBAC, device lifecycle) is in the **root `AGENTS.md`** - here only this
package's specifics. iOS has a **separate** provider (`packages/provider-ios`) -
don't mix the paths; the Android one is not touched when working on iOS.

## Package map

- **`api.ts`** - ~50 HTTP routes (port `28003`, `PROVIDER_API_PORT`) the server
  forwards actions to. A new action = a route here + a thin route in the server.
- **`worker.ts`** - one worker per device (lazy start, heartbeat, its own
  `wsPort` 28004+). Touch input goes by WS to `handleInput`; text/keys via the
  `/input` and `/keyevent` routes.
- **Image - scrcpy.** `scrcpy-server.jar` (`vendor/`, pushed to the phone); the
  stream is split by `scrcpy-stream-parser.ts` (frames `[type:u8][pts:u64be][data]`),
  the front decodes with WebCodecs. The address the provider announces is chosen
  by **`addresses.ts`** (`EXTERNAL_HOST` or the network interfaces). **https is
  required outside localhost** (WebCodecs) - `docs/en/https.md`.
- **`recording/`** - the session action log (artifact `kind:'actions'`) from the
  same input points; it names the hit element through the `TreeSource` seam:
  the lazy `dump-uiautomator.ts` or the fast `dump-daemon.ts` daemon
  (`packages/uidump`). Password-field redaction and the rest -
  `notes/en/session-recording*.md`.
- **Remote ADB** - separate ports `28100+` (`REMOTE_DEBUG_PORT_BASE`).

## Ports

| what | port | env |
|---|---|---|
| adb | 5037 | `ADB_PORT` |
| HTTP API | 28003 | `PROVIDER_API_PORT` |
| preview WS (per phone) | 28004+ | `WS_BASE_PORT` |
| remote ADB (per phone) | 28100+ | `REMOTE_DEBUG_PORT_BASE` |

## Tests / running

```bash
pnpm --filter @mdf/provider test -t "part of the test name"
./ops/farm.sh restart provider          # in the farm (the supervisor watches /healthz)
```

## Pitfalls

- **`any` at the adbkit/scrcpy boundary** is deliberate - an ESLint warning, not an
  error to "fix" in passing (same for the `react-hooks` rules).
- **The `uidump` daemon** reaches the hidden `UiAutomation` API via reflection -
  Android-version dependent, needs checking on hardware; only
  `vendor/mdf-uidump.jar` is committed, `packages/uidump/build/` is gitignored.
- **Releasing/expiring a session closes the control stream** (`disconnectViewers`,
  WS 4001) - otherwise a separate open window would keep controlling a phone that
  was handed back.
- `./ops/farm.sh` and `pnpm dev` fight over the same ports - `farm.sh stop` first.
