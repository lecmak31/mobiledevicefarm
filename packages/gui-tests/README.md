# GUI tests (`@mdf/gui-tests`)

UI tests in Playwright (`@playwright/test`) against a **running farm** -
by default against the Vite dev UI (`http://localhost:28000`, which
forwards `/api` to the server on 28001). The package doesn't start or
stop anything: the farm and Vite must already be running. The pre-release
test plan is kept in design notes outside the repository.

## Running

```bash
pnpm test:gui                                   # whole suite (~3 min)
pnpm test:gui -- tests/bookings.spec.ts         # one file
pnpm test:gui -- -g "Admin — pools"             # by name
GUI_BASE_URL=http://localhost:28001 pnpm test:gui   # different address (e.g. built UI on the server)
GUI_SHOW_KNOWN=1 pnpm test:gui                  # show the real reasons for known bugs
pnpm --filter @mdf/gui-tests report             # HTML report from the last run
```

Browser: the system Chrome (`channel: 'chrome'`) - Playwright's browsers
don't need to be downloaded. One worker, on purpose: all tests share one database,
and the device stubs hold real sessions.

`pnpm test` (turbo) skips this package - it needs a live farm, just like `@mdf/e2e`.

## Accounts and test data

- The global setup (`support/global-setup.ts` → `scripts/db.ts`, run with the
  server's `tsx`) creates **its own accounts** `e2e-gui-<run>-{admin,lead,tester,viewer,login,forced}@example.com`
  with random passwords - `ADMIN_PASSWORD` from `.env` is not used.
- Browser sessions are refresh cookies signed with the same `AUTH_SECRET`,
  saved in `.auth/` (files `0600`, gitignored, deleted after the run). This way
  the suite doesn't eat into the limit of 10 logins/min; the real login form
  is checked by `auth.spec.ts`.
- Devices are **stub rows** `E2E-GUI-*` (Android, iPhone, offline,
  retired, without a pool…) plus `e2e-gui-*` teams/pools. A separate "heartbeat"
  process keeps them online while the run lasts (it exits on its own when the parent dies).
- Cleanup after a run and before the next one: devices, sessions, bookings,
  artifacts, feedback, tokens, ADB keys, and teams and pools with the prefix are removed.
  Accounts referenced by the event log (FK `NO ACTION`) are
  **deactivated** (`is_active=false`, no password, `deleted_at`) instead of deleted.

## Farm settings

The settings form saves **all** keys at once, and some specs
deliberately toggle farm-wide settings. That's why the global setup takes a snapshot
of the whole `app_settings` table (`scripts/db.ts settings-snapshot` →
`.settings-snapshot.json`), every spec that changes settings calls
`restoreFarmSettings()` in `afterEach`, and the teardown restores the table exactly
(values, `updated_at`, `updated_by`; rows added by the run are
removed). If a run crashes before the teardown, the snapshot file stays and the next
run restores from it first. To inspect the table: `scripts/db.ts settings-dump`
(run like the rest - the server's `tsx`, `TMPDIR=/tmp`).

## Real phones

The suite **never** touches real phones: it filters the list to `E2E-GUI`,
and `scripts/db.ts` refuses to write other serial numbers. Hardware tests
(`tests/hardware.spec.ts`, tag `@hardware`) are disabled and run only
when explicitly requested, when nobody is working on the cabinet:

```bash
GUI_HARDWARE=1 GUI_ANDROID_SERIAL=<serial> GUI_IOS_SERIAL=<udid> pnpm test:gui -- --grep @hardware
```

## Known bugs

Tests marked `knownBug(...)` (a `test.fail` wrapper) document open
application bugs - they count as passed while the bug exists, and **fail the
run once someone fixes it** ("expected to fail, but passed"). Then remove the
marker. The described list of known bugs is kept in the test plan (design notes outside the repository).

## Files

| file | what it checks |
|---|---|
| `auth.spec.ts` | login, wrong password, logout, forced password change |
| `layout.spec.ts` | tabs per role, "More" menu at 1024-1920 px, PL/EN language, light/dark/system theme |
| `device-list.spec.ts` | search, platform/OS/status filters, "show offline", retire and restore, visibility per role |
| `device-control-android.spec.ts` | Android control screen: tabs, release, navigation guard, "busy", 404 instead of 403, viewer |
| `device-control-ios.spec.ts` | iOS screen: tabs, release, viewer, wrong platform |
| `bookings.spec.ts` | booking, conflict, cancellation, "only mine", takeover block |
| `dashboard.spec.ts` | panels per role, time range, counters, alerts |
| `artifacts.spec.ts` | artifact visibility, filters, grouping, file gone |
| `admin.spec.ts` | CRUD of users, teams and pools |
| `tokens-adb-keys.spec.ts` | API tokens (secret shown once, works, revocation), ADB keys |
| `admin-logs-settings.spec.ts` | event log (filters), feedback, farm settings |
| `farm-settings-effects.spec.ts` | effects of settings: announcement (header and login, levels), registration, identifier label, hidden tabs, SMS, default URL (Android/iOS), warning thresholds on the dashboard, saving the whole form, validation error, read-only |
| `i18n.spec.ts` | no Polish in EN, no hard-coded English in PL |
| `hardware.spec.ts` | `@hardware` - real preview, iOS Inspector, VoiceOver (disabled by default) |
