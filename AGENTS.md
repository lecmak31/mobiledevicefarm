# AGENTS.md

Guidance for AI agents and coding assistants working in this repository.
Tool-agnostic; `CLAUDE.md` points to this file.

## What this project is

A phone farm: screen preview and control from the browser, device assignment to
teams, bookings, usage log and session artifacts. Android first, iOS through a
separate provider. A pnpm + turbo monorepo, Node from `.nvmrc`, TypeScript in ESM
(`module: NodeNext` - internal imports end in `.js`, even when the source file
is `.ts`).

| package | role |
|---|---|
| `@mdf/server` | Fastify + Postgres (Drizzle) + Redis; `/api/v1`, SSE, metrics, and once built it also serves the UI |
| `@mdf/provider` | one instance per machine with phones attached; adb (adbkit) + scrcpy, one WebSocket per device |
| `@mdf/web` | React 19 + React Router + Vite + Tailwind 4 |
| `@mdf/shared` | types, zod schemas, roles and permissions, constants; **consumed from `dist/`**, not from sources |
| `@mdf/e2e` | scenarios against a live farm; deliberately outside `pnpm test` |
| `packages/agent` | Java APK (an `adbd` watchdog on the phone); built with `build.sh`, outside pnpm and turbo |
| `packages/uidump` | Java `app_process` program (UI tree dump daemon for the action log); built without Gradle → `vendor/mdf-uidump.jar` |
| `@mdf/provider-ios` | a **separate** provider for iPhones (a Mac next to the phones); go-ios + a WDA fork, MJPEG preview, it supervises and **installs** WDA itself (zero-touch) - see `packages/provider-ios/README.md` |
| `packages/ios-agent` | WebDriverAgent fork + a thin input channel (`FBFastInputServer`); applied to the Xcode project by `scripts/apply-to-wda.sh`, outside pnpm |

## Commands

```bash
docker compose up -d              # Postgres (5433) and Redis (6379)
./ops/farm.sh stop                # BEFORE starting `pnpm dev` - otherwise they fight over ports
pnpm dev                          # web 28000, API 28001, provider 28003
pnpm check                        # lint + typecheck + build + db:drift + test - the gate before a commit
```

A single test (package scripts are `vitest run`, so arguments pass through):

```bash
pnpm --filter @mdf/server test tests/auth.test.ts
pnpm --filter @mdf/web test tests/screens/device-list.test.tsx
pnpm --filter @mdf/provider test -t "part of the test name"
pnpm --filter @mdf/server test:watch
```

Database (the source of truth is `packages/server/src/db/schema.ts`, details in
`packages/server/migrations/README.md`):

```bash
pnpm db:generate                  # migration from the schema.ts ↔ migrations diff; commit BOTH
pnpm db:migrate                   # apply to the local database
pnpm db:drift                     # the same check that fails `pnpm check`
```

Running the farm: `./ops/farm.sh start|stop|status|logs <service>|restart`,
install and update `./ops/install.sh`, release `./ops/release.sh minor`, offline
bundle for a farm without internet `./ops/bundle.sh <tag>` (deploy: `./ops/deploy.sh --bundle <file>`),
certificate for an IP address `./ops/cert.sh <ip>`. The `uidump` daemon is built
separately: `./packages/uidump/build.sh` (needs the Android SDK).

`pnpm e2e` needs a running farm (`./ops/farm.sh start`); it creates its own
accounts (`e2e-*`, not from `.env`), and scenarios use real HTTP and real Chrome.
GUI: `pnpm test:gui` (Playwright, `packages/gui-tests`). End-to-end scenarios:
`notes/en/e2e-scenarios.md`. Deploying and rolling back: `docs/en/versioning.md`.

## Architecture

**Two platforms, two providers, one model.** Android (`@mdf/provider`, adb+scrcpy)
and iOS (`@mdf/provider-ios`, go-ios+WDA) are **separate, independent** providers -
each has its own `AGENTS.md` in its package with the platform specifics
(`packages/provider/AGENTS.md`, `packages/provider-ios/AGENTS.md`). What follows is
**shared** (server, Redis, sessions, RBAC, settings); provider details live in the
package files. iOS **does not touch** the Android path - the integration
(`platform`, `apiBaseUrl`, per-provider routing) is additive, with a fallback to
the old behavior.

**The server never touches adb.** Device routes in `packages/server/src/routes/devices.ts`
check permissions and visibility, then forward the action over HTTP to the
provider (`PROVIDER_API_URL`, port 28003, ~50 routes in `packages/provider/src/api.ts`).
A new phone action is usually a pair: a route in the provider + a thin route in
the server.

**Device state flows through Redis, not HTTP.** The provider publishes
`mdf:device:state`, `mdf:device:heartbeat` and `mdf:device:transition`, and keeps
a snapshot in the `mdf:device:<serial>` key (field `state`). The server listens
(`messaging/device-subscriber.ts`), writes to the database, rebuilds from the
snapshots whatever it missed (SCAN; a `lastAppliedAt` marker prevents overwriting
fresher state), and fans out to browsers over SSE `/api/v1/events/devices`.

**The screen image bypasses the server.** The browser connects by WebSocket
directly to the provider (28004+, one port per phone), authorizing with a one-time
ticket from Redis (`mdf:stream-ticket:*`, `GETDEL`, 60 s) issued earlier by the
server. The address the provider announces is chosen by
`packages/provider/src/addresses.ts` (from `EXTERNAL_HOST` or the network
interfaces). Video comes from `scrcpy-server.jar` (`vendor/`) pushed to the phone,
the provider splits the stream (`scrcpy-stream-parser.ts`), and the browser decodes
with WebCodecs - **hence https is required outside localhost** (`docs/en/https.md`).
Remote ADB uses separate ports 28100+.

**Control and the action log.** Taps/scrolls go by WebSocket to
`worker.ts:handleInput`; text and keys via the HTTP routes `/input` and `/keyevent`.
The `packages/provider/src/recording/` module records the session action log from
those points (artifact `kind:'actions'`) and names the hit element from a UI tree
dump through the swappable `TreeSource` seam (lazy `uiautomator dump` or the fast
`packages/uidump` daemon). Password-field redaction and the rest are described in
`notes/en/session-recording*.md`. Releasing/expiring a session **closes the control
stream** (`disconnectViewers`, WS code 4001) - otherwise a separate open window
would keep controlling a phone that was handed back.

**Device lifecycle.** A phone registers through the subscriber on state from the
provider. "Offline" is automatic and temporary; permanent detaching is a **soft
retire** (`devices.retiredAt`, route `DELETE /:serial`, the "Retired" filter,
`POST /:serial/restore`) - the subscriber clears the marker itself when the phone
comes back `online`. Retired devices don't count towards warnings.

**Permissions have one source:** `ROLE_PERMISSIONS` and `roleHasPermission` in
`@mdf/shared`. The server guards routes with them (`middleware/rbac.ts`), and the
UI uses them to decide what to show at all. Lack of access to a device is reported
as **404, not 403** - the distinction would reveal what's in someone else's
cabinet. Same pattern: the visibility guard is a `preHandler` hook on all routes
with `:serial`, so it also covers routes not written yet.

Authentication: JWT in a cookie or `Authorization: Bearer`, plus API tokens for
automation - both paths go through `middleware/auth.ts` and both are subject to
the "forced password change" lock.

**Farm settings** are a CLOSED registry `SETTINGS` in `settings.service.ts` (a key
outside the registry is rejected). Some reach the login screen BEFORE login via
the `/public/info` route (`announcement`, `signupOpen`, the custom label of the
identifier field from `auth.identifierLabel`) - a new setting visible before login
is added there.

## Conventions

- **All code in English.** In **English**: identifiers (functions, methods,
  variables, parameters, types/interfaces and their fields, internal object keys),
  wire contract keys (HTTP/pub-sub/JSON columns in the DB), i18n **keys**,
  **comments**, developer messages (logger/console/`Error`, CLI texts in `ops`),
  **test titles** (`describe`/`it`/`test`; Polish UI strings and
  bilingual regexes inside assertions stay, they are test data)
  and **commit messages** (conventional commits with an English description:
  `feat(web): booking calendar with a grid`; older history is in Polish).
  **Documentation is bilingual**: `docs/en/` and `docs/pl/` hold the same files
  under the same English names (a change to one gets mirrored in the other), and
  root README, SECURITY and THIRD-PARTY-NOTICES are English with `*.pl.md`
  Polish versions. Code and English files link to `docs/en/`, Polish ones to
  `docs/pl/`. `docs/` is only for people running the farm (setup, https,
  remote debug, versioning…). Design notes, plans, measurements, the roadmap and
  test checklists live in `notes/en|pl/` - **gitignored, kept locally only**;
  code comments may point there, public docs and READMEs must not.
  Only these stay in **Polish**: UI texts and translation **values**
  (`pl.ts` is the app's Polish locale). Some **file names** stayed Polish (`adresy.test.ts`,
  `uprawnienia-tras.test.ts`, `scenariusze/`, `motyw.test.ts`) - they weren't
  migrated; a new file preferably in English, but follow the directory's style.
- **A comment says "why" - in English and concisely.** The dominant style, worth
  keeping: a comment explains the reason (often the failure that forced it), not
  "what the code does". Keep the gist and the load-bearing facts (numbers, models,
  thresholds), but short - no multi-paragraph stories.
- **Translations:** `web/src/lib/i18n/en.ts` defines the set of keys, `pl.ts` must
  cover it completely (the type enforces it). Keys are semantic and in English
  (`devices.title`, `presentation.windowTitle`) - the translations (values) stay in
  their languages. Exception: `a11y.daltonizer*` is the name of an Android
  setting, not Polish. New UI text goes into both files or it doesn't compile.
- **One version number for the whole farm**; the contract is `/api/v1`. The
  "Unreleased" entry in `CHANGELOG.md` is written in English and BEFORE
  `ops/release.sh` (draft: `node ops/changelog.mjs draft`) - without it the release
  refuses; the tag and the GitHub Release carry that entry.
- Server tests: `tests/helpers/db.ts` (`resetDatabase`) and `tests/helpers/users.ts`;
  screen tests: `tests/helpers/render.tsx` (`renderScreen` with real translations
  and theme). Web tests run in English (jsdom) - make text selectors bilingual.

## Pitfalls

- **`@mdf/shared` is read from `dist/`.** A change in it is invisible to the other
  packages until you build it (`pnpm --filter @mdf/shared build`); `pnpm dev` keeps
  `tsc --watch` running, and turbo forces `^build` before tests.
- **A frontend change doesn't show after just `farm.sh restart`.** In prod mode the
  server serves the BUILT UI from `packages/web/dist` - after a change you need
  `pnpm --filter @mdf/web build` (or `./ops/install.sh`) and a browser refresh.
  In `pnpm dev` Vite reloads on its own.
- **Server tests need Postgres** and create their own `<name>_test` database,
  clearing tables between cases. `DATABASE_URL` in `.env` should point at the dev
  database - `vitest.config.ts` adds the suffix.
- **Changing `schema.ts` without `db:generate` breaks the build** (`db:drift`).
  Generated migrations are not edited after being committed - their hash goes into
  the tracking table. `db:baseline` is a one-time operation on a pre-migration
  database.
- **`packages/uidump/build/` holds intermediates** (gitignored); only
  `vendor/mdf-uidump.jar` is committed. The daemon reaches the hidden
  `UiAutomation` API via reflection - Android-version dependent, needs checking on
  hardware.
- `./ops/farm.sh` and `pnpm dev` fight over the same ports; the farm supervisor
  polls `/healthz` every 10 s and restarts a service that went quiet.
- In ESLint, `any` at the adbkit/scrcpy boundary and the `react-hooks` rules are
  warnings, not errors - deliberately, not something to "fix" in passing.
