# E2E scenario catalog

**English** · [Polski](../pl/e2e-scenarios.md)

A list of real user journeys through the whole farm — from login to a phone
dying mid-session — noting **where** each scenario is checked today. It
complements [the test plan](test-plan.md): the plan says which features are in
scope, what the risk is, what the release checklist looks like, and which bugs
are known; this document goes one level deeper — down to the steps and the
expected result. We don't repeat the release checklist, the screen inventory, or
the known-bugs table here.

## How to read this

**Priority** (the same scale as the risk in the test plan):
**H** — a leak of someone else's data, loss of a session/work, a locked phone or
farm; **M** — a feature doesn't work but there's a workaround; **L** — cosmetic.

**Automation** — where the scenario is checked today:

| marker | what it is | how to run |
|---|---|---|
| `E:file` | `packages/e2e/scenariusze/<file>.test.ts` — real HTTP (and Chrome in `interfejs`) against a live farm, `E2E-*` dummies | `pnpm e2e` |
| `G:file` | `packages/gui-tests/tests/<file>.spec.ts` — Playwright/Chrome against a live farm, `E2E-GUI-*` dummies | `pnpm test:gui` |
| `G:hardware` | `hardware.spec.ts`, tagged `@hardware`, only with `GUI_HARDWARE=1` and a phone number | see test plan §4/8 |
| `J:server/…`, `J:web/…`, `J:provider/…`, `J:ios/…` | package unit/integration tests (`packages/server/tests`, `packages/web/tests[/screens]`, `packages/provider/tests`, `packages/provider-ios/tests`) | `pnpm test` |
| `R` | manually at the rack, on a real phone (listed in test plan §5) | a human |
| `—` | nowhere | |

Dummy devices have no provider: the preview doesn't stream, and
phone-dependent tabs show error states. That's why everything that happens **on**
the phone has, at best, `J` + `R` today.

**Shared preconditions** (not repeated in the tables): the farm is up
(`/healthz` → `ok`), teams A and B exist, a shared pool (no team), team A and B
pools, a phone in each of them and one with no pool ("quarantine"); accounts for
every role. That's exactly the `packages/e2e/fixtures.ts` dataset.

## Actors and roles

Source of truth: `ROLE_PERMISSIONS` in `packages/shared/src/constants.ts`.

| actor | what they do on the farm | what they can't do |
|---|---|---|
| **viewer** | sees the phone list within their scope, the dashboard, artifacts, others' reservations, settings (read-only), their own tokens and keys | take over a phone, reserve, control |
| **tester** | everything viewer does + take over and control, reservations, remote ADB | manage accounts, pools, teams, settings; see the people ranking or the log |
| **team-lead** | everything tester does + the account list (`user:view`) and the people ranking | manage accounts; see other teams' pools (a lead is not an admin) |
| **admin** | everything on the farm: accounts, teams, pools, settings, the log, feedback, forced release, retiring phones | take over super-admin accounts or grant that role |
| **super-admin** | `*` — including managing super-admins | — |
| **automation (API token)** | the same as the owner account, via `Authorization: Bearer` | issue/revoke/list tokens; anything beyond the owner |

Visibility scope: a pool with no team = shared (everyone), a team pool = only
that team, a phone with no pool = admin only. Someone else's phone is a **404,
not a 403**.

---

## 1. Account: login, sign-up, passwords

| ID | preconditions | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| AUTH-01 | tester account | 1) `/login` 2) email + password 3) "Sign in" | lands on the device list; the header shows the account | H | G:auth, J:server/auth, J:web/dashboard-login |
| AUTH-02 | tester account | log in with the **username** instead of the email | let in the same way | M | G:auth, J:server/signup, J:web/dashboard-login |
| AUTH-03 | an account | wrong password | a readable message, stays on `/login`; an entry in the log | H | G:auth, J:server/auth |
| AUTH-04 | — | wrong password for an existing account vs a non-existent email | identical response code and body (no account enumeration) | H | E:sciezki, J:server/auth |
| AUTH-05 | account disabled by an admin | log in with the correct password | 403 with a specific reason; a wrong password for a disabled account = same as non-existent | H | E:sciezki |
| AUTH-06 | not logged in | visiting `/`, `/dashboard`, `/admin/users`… | redirect to `/login` | H | G:auth |
| AUTH-07 | not logged in | `GET /devices`, `/audit`, `/alerts`, `/artifacts`, `/users`, `/settings` with no token | 401/403 | H | E:uprawnienia |
| AUTH-08 | logged in | "Sign out" | logged out, the refresh cookie invalidated, back to `/login` | M | G:auth |
| AUTH-09 | `auth.signup.enabled` = true (default) | 1) `/login` → "Create account" 2) email, username, password ×2 | a `tester` account with no forced password change, let in right away; sees only the shared pool | H | J:server/signup, J:web/dashboard-login |
| AUTH-10 | sign-up closed in settings | the "Create account" link and `POST /auth/signup` directly | the link is hidden; the route refuses (`signup_disabled`) | H | J:server/signup, J:web/dashboard-login |
| AUTH-11 | sign-up open | a username with a space / a taken email / a taken username / mismatched passwords | refusal stating **which** field is taken, in English in EN | M | J:server/signup, J:web/dashboard-login, G:admin (duplicate username) |
| AUTH-12 | — | `POST /auth/register` with no token and as a tester | 401 / 403 — creating others' accounts only via an admin | H | E:sciezki, E:uprawnienia, J:server/auth |
| AUTH-13 | an admin creates an account with a temporary password | 1) first login with the new account | `mustChangePassword: true`; the `/change-password` screen, the rest blocked | H | E:sciezki, G:auth, J:server/auth |
| AUTH-14 | AUTH-13 | setting your own password (current, new, repeat) | the old password stops working, the new one works, the block lifted | H | E:sciezki, G:auth, J:web/change-password, J:server/user-password |
| AUTH-15 | forced change | an API call (via session and via API token) before the password change | refusal — the block covers both auth paths | H | J:server/tokens (`respektuje wymuszoną zmianę hasła`) |
| AUTH-16 | `/change-password` | password < 12 chars / from the obvious list / mismatched repeat / wrong current | refusal with the reason from the API, not "Validation failed"; a Caps Lock warning | M | J:web/change-password, J:server/password-policy |
| AUTH-17 | admin in `/admin/users` | 1) "Reset code" on an account 2) the user on `/login` → "Forgot password" → code + new password | the new password works, the old one doesn't; the code is one-time; a wrong code and an unknown login give the same error | H | J:server/password-reset, G:admin (code generation only) |
| AUTH-18 | email configured (`emailResetEnabled`) | "Forgot password" → email → code from the email → new password | the code arrives at an existing address; an unknown address — the same response, nothing sent | M | J:server/forgot-password |
| AUTH-19 | email not configured | "Forgot password" | the screen points to an admin (a code), doesn't promise an email | M | J:server/forgot-password (200 with no send) |
| AUTH-20 | admin sets a custom field label (`auth.identifierLabel`) | visiting `/login` before logging in | the field label changed; the username rules unchanged | L | J:server/public-info, J:web/dashboard-login |
| AUTH-21 | admin enabled a message (`announcement.*`) | `/login` and the screens after login | a bar in the severity color; info/warning can be dismissed for the session, a critical one can't | M | J:server/public-info, J:web/announcement |
| AUTH-22 | logged in, the access token (15 min) expires | keep working past > 15 min | a silent refresh from the cookie; no interruption of the phone session | H | — |
| AUTH-23 | the refresh cookie expired / the password was changed elsewhere | any action | the message "Your session has expired. Sign in again.", back to `/login` | M | — |
| AUTH-24 | account deleted by an admin | re-registering with the same email and username | possible (the email and username return to the pool), the session history remains | L | J:server/user-delete |

## 2. Device list and visibility

| ID | preconditions | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| LIST-01 | shared data | an admin opens the list | sees all phones, including quarantine (no pool) and team B's pool | H | E:widocznosc, G:device-list |
| LIST-02 | tester with no team | the list | the shared pool only | H | E:widocznosc, J:server/device-visibility |
| LIST-03 | tester / viewer / team A lead | the list | the shared pool + pool A; never B or quarantine | H | E:widocznosc, G:device-list |
| LIST-04 | team A tester | `GET /devices/<phone B>` and every route with `:serial` (control, keyevent, stream-ticket, shell, info) | 404, not 403 | H | E:widocznosc, G:device-control-android, J:server/device-visibility |
| LIST-05 | the list opened by the tester and via the API | comparing the numbers on screen and in `GET /devices` | identical sets | H | E:interfejs |
| LIST-06 | tester | the search box, platform filter, OS-version filter | the table narrows; the result still within the visibility scope | M | G:device-list, J:web/device-list |
| LIST-07 | phone offline | the status tabs and the "show offline" toggle | offline hidden by default, visible after toggling | M | G:device-list |
| LIST-08 | admin, phone offline | "Retire" → the "Retired" tab → "Restore" | disappears from the list, is under Retired with `retiredAt`, comes back after restoring; doesn't count toward alerts | M | G:device-list, J:server/devices, J:server/device-alerts |
| LIST-09 | admin, phone online | attempt to retire | refusal (offline only) | M | G:device-list, J:server/devices |
| LIST-10 | a retired phone comes back online | plugging in the cable | the retirement marker clears itself | M | R |
| LIST-11 | tester | no Retired tab and no Retire buttons | — | M | G:device-list, J:server/devices |
| LIST-12 | viewer | the list | sees phones with the explanation "you don't take over phones", with no links to the control screen | M | E:interfejs, G:device-list |
| LIST-13 | an Android and an iPhone on the list | clicking a row | Android → `/devices/:serial`, iPhone → `/ios/:serial` | M | G:device-list |
| LIST-14 | someone is holding a phone | a teammate looks at the list | the status `busy` and who's holding it | H | E:sciezki, G:device-control-android |
| LIST-15 | an ongoing / upcoming reservation | the list | a reservation marker, distinguishing your own from someone else's | M | J:server/bookings |
| LIST-16 | two browsers | a phone taken over/released in one | the other updates live (SSE `/events/devices`) without a refresh | M | R |
| LIST-17 | admin | renaming a phone / changing its label (✎) | saved, visible to everyone | L | J:web/device-list |
| LIST-18 | a freshly connected phone | plugging the cable into the provider | appears for the admin with no pool (quarantine), for no one else | H | E:widocznosc (dummy), R |
| LIST-19 | moving a phone between pools (shared → A → B → quarantine) | after each move, each role's list | exactly the right people see the phone; the admin always; the phone in one pool at a time | H | E:przeniesienia, E:sciezki |
| LIST-20 | a person moved from team A to B | the list without re-logging in | loses A, gains B, shared unchanged | H | E:przeniesienia, E:sciezki |

## 3. Taking over and releasing a phone

| ID | preconditions | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| SES-01 | tester, a free Android phone | 1) click on the list 2) work 3) "Release" → confirmation | session 201, the phone `busy`; after release back to the list, the phone free, the session has a duration | H | E:interfejs, E:sciezki, G:device-control-android, J:server/devices |
| SES-02 | tester, a free iPhone | same on `/ios/:serial` | same | H | G:device-control-ios, J:server/ios-session |
| SES-03 | a phone held by tester A | a teammate tries to take over | 409; the screen "Device is in use by another user" | H | E:interfejs, G:device-control-android |
| SES-04 | a tester holds a phone | a second takeover with the same account (a second tab) | one active session; after release, none | H | E:sciezki, J:server/session-selection |
| SES-05 | a phone held by A | `DELETE /control` by a teammate | A's session untouched | H | E:sciezki, J:server/session-selection |
| SES-06 | a phone held by someone | an admin releases it from the list (forced) | the session ends; the owner's preview disconnects | H | J:server/session-selection, R |
| SES-07 | viewer | `POST /control` (also with an empty body and a JSON header) | 403 outright, not 400 | H | E:uprawnienia, G:device-control-android |
| SES-08 | viewer → an admin promotes to tester | takeover without re-logging in | works immediately | M | E:sciezki |
| SES-09 | the control screen | "Release" → "Cancel" in the dialog | the session stays | M | G:device-control-android |
| SES-10 | the control screen | leaving via the navigation bar | a prompt before giving up the phone | M | G:device-control-android |
| SES-11 | the control screen | closing the browser tab | the phone released (`keepalive`), no hanging `busy` | H | R |
| SES-12 | release | a 1–5 rating + a comment in the release dialog | the feedback goes to `/feedback`; a failure doesn't block the release | L | J:web/feedback, G:admin-logs-settings (both admin-view only; submitting the feedback itself — —) |
| SES-13 | a command with no session | `keyevent`/`input`/`shell` from someone not holding the phone | 403 `session_required` | H | J:server/device-session-guard |
| SES-14 | an active session | any action on the phone | `lastActivityAt` grows; mere state polling and heartbeat don't extend it | H | E:sciezki, J:server/session-activity |
| SES-15 | an active session | an admin moves the phone to a pool the person in session can't see | the session doesn't stay "forever": either the person in session releases, or the admin does | H | E:przeniesienia |
| SES-16 | Android release | after a session with an installed APK and changed accessibility settings | the APK uninstalled (except `cleanup.keepInstalled`), accessibility restored; the result in the log | H | J:server/cleanup, J:server/accessibility-restore, J:provider/cleanup-apps, R |
| SES-17 | iOS release | after a session with a VoiceOver change and an .ipa install | VoiceOver restored, apps outside the snapshot uninstalled, the WDA runner protected | H | J:server/ios-session, R |
| SES-18 | the provider doesn't respond | takeover and release | takeover and release go through (cleanup/logcat don't block) | H | J:server/artifacts, J:server/cleanup |
| SES-19 | phone offline | attempt to take over | refusal | M | J:server/devices |
| SES-20 | an account holds a phone | an admin deletes that account | refusal (release first) | M | J:server/user-delete |

## 4. Live preview and control

| ID | preconditions | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| LIVE-01 | Android, localhost | takeover | "Streaming" preview in < 5 s (scrcpy → WebSocket to the provider → WebCodecs) | H | G:hardware, R |
| LIVE-02 | LIVE-01 | touch, scroll, long-press, physical keyboard | the phone reacts; Tab with focus on the frame goes to the phone, Shift+Tab exits | H | J:web/device-control, R |
| LIVE-03 | another machine on the network, HTTPS (`docs/en/https.md`) | takeover | the preview works; over http outside localhost a readable message about missing WebCodecs | H | J:web/decoder-reason, R |
| LIVE-04 | a stream ticket | using the same ticket twice / after 60 s | the second use and an expired ticket rejected | H | — (no ticket test), R |
| LIVE-05 | the control screen | "Separate window" | the preview alone in a new window with the model in the title; closing the window doesn't release the phone | M | J:web/device-screen, R |
| LIVE-06 | Android | "Sound: on" | the phone's audio in the browser | M | J:web/audio-schedule, R |
| LIVE-07 | iPhone | takeover | MJPEG preview; tap, swipe, long-press, text via the WDA channel | H | G:hardware, J:ios/wda-command, R |
| LIVE-08 | the control screen | presentation simulation (color/color-blindness) | the preview changed, farm screenshots and recordings untouched | L | J:web/screen-presentation, J:provider/screen-presentation |

## 5. The Android screen — tabs (`DeviceControl.tsx`)

The dummies in `G:device-control-android` check that each tab renders (for the
admin, the lead, and the tester) and doesn't crash the page; they don't perform
actions.

| ID | tab | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| AND-01 | Tools | Home/Back/Recents, volume, power | the right `keyevent`, an entry in the action log | H | J:web/device-control, R |
| AND-02 | Tools | typing text, opening a URL, clipboard (read/write) | text on the phone, URL in the browser, clipboard both ways | M | J:web/device-control, R |
| AND-03 | Tools | screenshot; recording start/stop | a PNG file; MP4 ≤ `recording.maxMinutes` | M | J:provider/screen-record, R |
| AND-04 | Tools | rotate, screen off, panels (notifications/quick settings) | the phone does it | M | R |
| AND-05 | Tools | **Restart → System** | a "Rebooting…" overlay, the session does NOT end, the preview comes back (new port) | H | J:web/device-control, R |
| AND-06 | Tools | Restart → Recovery | a warning before sending, the mode passed through | M | J:web/device-control |
| AND-07 | Device | opening the tab | battery, storage, network, SIM; on a provider error a readable error state | M | G:device-control-android (error state), J:web/device-health, R |
| AND-08 | Device | toggling Wi-Fi / Bluetooth; an admin edits the label | a change on the phone; the label saved | M | R |
| AND-09 | Files | browsing, entering a directory, download, upload, delete | the operations work; a provider error ≠ "Empty directory" | M | J:web/device-control, R |
| AND-10 | Apps | list, launch, uninstall; pinned (`apps.pinned`) at the top | works; pinned first | M | J:web/device-control, R |
| AND-11 | Apps | APK install: drag-and-drop and from the tab | installed; an error in the app dialog, not a native `alert` | H | J:web/device-control, R |
| AND-12 | Accessibility | TalkBack, font size, contrast, color-blindness, long-press duration | a change on the phone; after release, back to the pre-session state | M | J:server/accessibility-restore, J:provider/accessibility, R |
| AND-13 | Accessibility | the provider didn't read the settings | a message and "retry", not an eternal "Loading…" | M | G:device-control-android |
| AND-14 | Audit | running an audit; "Check at 200% font" | results in the interface language; the font restored after the check | M | J:web/a11y-audit, J:provider/a11y-audit, R |
| AND-15 | Shell | the command `getprop ro.product.model` | a result; an entry in the event log | H | J:web/device-control, R |
| AND-16 | Logcat | download / live read | log lines; a load error readable | M | J:web/device-control, R |
| AND-17 | Remote debugging | see §8 | | | |
| AND-18 | SMS | `sms.reader.enabled` = true, a phone with a SIM | the tab visible; the latest SMS (codes) | M | J:provider/sim, J:web/sim-badge, R |
| AND-19 | viewer on the Android screen | visiting `/devices/:serial` | the phone's data and the "preview only" explanation, a single "Device" tab, no Tools panel, no session | M | G:device-control-android |
| AND-20 | PL language | each tab | no hard-coded English | L | G:i18n |

## 6. The iOS screen — tabs (`IosControl.tsx`)

| ID | tab | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| IOS-01 | Tools | Home, volume, lock, rotate, Control Center/Notifications, URL, text | the phone does it; a rotation refusal gives a hint without losing the session | H | J:web/ios-control, J:ios/wda-command, R |
| IOS-02 | Tools | screenshot, recording start/stop | a file | M | R |
| IOS-03 | Inspector | "Refresh tree" on a busy screen | the UI tree in ≤ ~30 s; past `source_timeout`, not "Action failed" | M | G:hardware, J:ios/wda-readiness, R |
| IOS-04 | Device | opening | the phone's data; a partial read shows data + a warning; a timeout allows a retry | M | J:web/ios-control, J:ios/device-info |
| IOS-05 | Apps | list, launch, uninstall, .ipa install | works; protected apps (the WDA runner) can't be uninstalled | H | J:ios/protected-apps, R |
| IOS-06 | Logs | syslog Start/Stop | lines flow and stop | L | R |
| IOS-07 | Accessibility | reading and toggling VoiceOver; sound | the state read, the toggle works, restored after the session | M | G:hardware, J:web/ios-accessibility, J:server/ios-session, R |
| IOS-08 | viewer | `/ios/:serial` | a no-permission message, no session | M | G:device-control-ios |
| IOS-09 | an Android number on the iOS route | `/ios/<Android serial>` | "not found" | L | G:device-control-ios |
| IOS-10 | opening the screen | a quick exit during `acquire`; StrictMode | the late session released, no double acquisition | H | J:web/ios-control |
| IOS-11 | a fresh iPhone with no WDA | connecting | WDA installs itself (zero-touch, requires `WDA_TEAM`) | M | R |

## 7. Reservations (`/bookings`)

| ID | preconditions | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| BOOK-01 | tester | 1) form: phone, start, end 2) "Book" 3) the list and calendar 4) "Cancel" | the reservation visible in the list and the grid; after cancellation it disappears | H | G:bookings, J:server/bookings, J:web/bookings |
| BOOK-02 | an existing reservation A | a second person for an overlapping slot | refusal stating whose reservation it is; in English in EN | H | E:sciezki, G:bookings, J:server/bookings |
| BOOK-03 | a reservation until 10:00 | another from 10:00 | accepted (adjacent windows) | M | J:server/bookings |
| BOOK-04 | — | a slot in the past / end before start / longer than the limit | refusal with a readable reason | M | G:bookings, J:server/bookings |
| BOOK-05 | someone else's reservation | "Show only mine" | the other's disappears from the list | L | G:bookings |
| BOOK-06 | someone else's reservation | a tester tries to cancel / an admin cancels | tester — refusal; admin — cancelled | M | G:bookings, J:server/bookings |
| BOOK-07 | viewer | `/bookings` | the form isn't offered; the API refuses | M | G:bookings |
| BOOK-08 | team A tester | reserving a team B phone (API) | 403/404 — you can't reserve what you can't see | H | E:widocznosc |
| BOOK-09 | someone else's ongoing reservation | attempt to take over the phone | refusal; the screen says who and until when | H | G:bookings, J:server/bookings |
| BOOK-10 | your own ongoing reservation | takeover | works | H | J:server/bookings |
| BOOK-11 | someone is holding the phone ad hoc, someone else's reservation starts shortly | taking over just before | the warning "will be released on {time} — booked by {name}" | H | J:server/bookings, R |
| BOOK-12 | **takeover at the reservation start**: X holds the phone, Y's reservation begins | waiting for the window to start | the scheduler takes the phone from X (X's preview disconnected), the phone goes to Y; it doesn't take it from the booker themselves | H | J:server/bookings (scheduler), R |
| BOOK-13 | a reservation ends | the window's end | the session ended, the phone released; a slept-through window → `expired` | H | J:server/bookings |
| BOOK-14 | a series: daily / weekdays | "Repeat" in the form | an occurrence for each day (no weekends for weekdays), as ordinary reservations | M | J:server/bookings, J:web/booking-calendar |
| BOOK-15 | a series with colliding slots | creation | the colliding ones skipped with the message "{count} dates were skipped"; when all collide — refusal | M | J:server/bookings |
| BOOK-16 | a series in progress | "Cancel series" | future ones cancelled, ongoing/past untouched; you can't cancel someone else's series | M | J:server/bookings |
| BOOK-17 | the calendar | scrolling weeks, overlapping blocks | the grid layout readable | L | J:web/calendar-layout, J:web/booking-calendar |

## 8. Remote ADB and keys

| ID | preconditions | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| ADB-01 | tester | `/settings/adb-keys` → pasting `~/.android/adbkey.pub` | the key with a fingerprint; the name from the key comment | M | G:tokens-adb-keys, J:server/adb-keys, J:web/adb-keys |
| ADB-02 | — | text that isn't a key; a short base64 string | 400 with a readable message, not 500 | M | G:tokens-adb-keys, J:server/adb-keys |
| ADB-03 | a key added | the same key a second time / someone else's key | refusal (in English in EN) | M | G:tokens-adb-keys, J:server/adb-keys |
| ADB-04 | — | listing and deleting | you see only your own keys; you can't delete someone else's | H | G:tokens-adb-keys, J:server/adb-keys |
| ADB-05 | no key | "Enable" in the remote-debugging tab | refusal with a pointer to the keys | M | J:server/adb-keys |
| ADB-06 | a key added, an active session | 1) "Enable" 2) `adb connect <host>:<port 28100+>` from a laptop 3) `adb shell` | the connection works only with a registered key; the status visible | H | J:provider/remote-debug-activity, R |
| ADB-07 | ADB-06 | "Disable" / release / session expiry | the port closed, the laptop's `adb` disconnected | H | R |
| ADB-08 | an active session | adding and removing `forward`/`reverse` port forwards | the list current, the ports work | M | R |

## 9. Artifacts (`/artifacts`)

| ID | preconditions | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| ART-01 | `artifacts.logcat.enabled` (default) | session → release → `/artifacts` | a logcat entry with a line count and size; an empty log isn't saved | M | J:server/artifacts, J:provider/logcat-capture, R |
| ART-02 | several people's artifacts | a tester opens the list | their own only | H | G:artifacts, J:server/artifacts |
| ART-03 | — | admin: the search box, a person filter, grouping | sees everyone; the filters work | M | G:artifacts |
| ART-04 | someone else's artifact | `GET /artifacts/:id/download` as a tester | 404 | H | E:widocznosc (when there's an artifact on the farm), J:server/artifacts |
| ART-05 | your own artifact | "Download" | the file downloaded | M | J:server/artifacts, R |
| ART-06 | the file vanished from the provider | "Download" | 410 and a clear message | M | G:artifacts, J:server/artifacts |
| ART-07 | an app crashes in a session (`artifacts.crash.enabled`) | "Crashes this session" | a crash entry with a stack; if empty → "No crash records." | M | J:provider/crash-detect, R |
| ART-08 | `artifacts.actions.enabled` = true | a session with touches and text → an `actions` artifact | an action log with the name of the hit element | M | J:provider/recording, R |
| ART-09 | ART-08 + `artifacts.actions.redactPasswords` | typing a password into a password field | the text masked (except PIN keyboards) | H | J:provider/recording, R |
| ART-10 | logcat disabled in settings | a session | no logcat is produced | L | J:server/artifacts |
| ART-11 | `artifacts.retentionDays` | an artifact older than retention | deleted by cleanup | L | — |

## 10. Dashboard and alerts (`/dashboard`)

| ID | preconditions | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| DASH-01 | admin | the dashboard | counters, fleet panels, the people ranking | M | G:dashboard, J:server/analytics |
| DASH-02 | tester | the dashboard | numbers yes, the people ranking no (`/analytics/top-users` 403) | H | E:interfejs, E:uprawnienia, G:dashboard |
| DASH-03 | tester | the counters and "Top devices" | only phones within the tester's scope | H | E:widocznosc, G:dashboard |
| DASH-04 | alerts about out-of-scope phones | "Needs attention" for a tester | no other people's numbers and no quarantine | H | E:widocznosc, G:dashboard, J:server/device-alerts |
| DASH-05 | — | the time-range toggle | the session panels recomputed and rewritten | L | G:dashboard |
| DASH-06 | an iPhone on the farm | "By OS version", "Top devices" | iOS not labeled as "Android" | L | G:dashboard |
| DASH-07 | a phone silent > `alerts.offlineMinutes` | waiting | an "offline" alert, a single one (not every minute); closes itself after it returns | M | J:server/device-alerts |
| DASH-08 | battery < threshold without charging / temperature > threshold / session > `alerts.sessionHours` | — | the appropriate alert; on the charger, no battery alert | M | J:server/device-alerts |
| DASH-09 | `alerts.enabled` = false | — | no new alerts | L | J:server/device-alerts |
| DASH-10 | one panel gets a 403/error | the dashboard | the rest of the panels work | M | J:web/dashboard-login |
| DASH-11 | two providers (Android, iOS) | the providers panel | each with its version; no "orphans" after a restart | M | R |

## 11. Administration

| ID | preconditions | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| ADM-01 | admin | `/admin/users`: new account → change role and team → deactivate/activate → reset code → set password → delete | each step effective and visible on the list; an account with a set password must change it | H | G:admin, J:server/admin-routes, J:server/user-password, J:server/user-delete |
| ADM-02 | admin | changing an account's team/role | effect from that person's next request, no re-login | H | E:sciezki, E:przeniesienia |
| ADM-03 | admin | deleting your own account | refusal | M | J:server/user-delete |
| ADM-04 | admin and super-admin | the admin tries: password/reset code/deactivation/demotion/deletion of a super-admin, granting the super-admin role | all rejected; the super-admin can | H | J:server/super-admin |
| ADM-05 | tester, lead | typing `/admin/users` (and teams, pools, audit, feedback) into the address bar | no management forms (route guard), the API 403 | H | G:admin, E:interfejs (tabs) |
| ADM-06 | lead | `GET /users` | a list with no password hashes or tokens | H | E:widocznosc, E:uprawnienia |
| ADM-07 | admin | `/admin/teams`: create, edit, delete | works | M | G:admin, J:web/admin-teams |
| ADM-08 | admin | `/admin/pools`: a team pool → assign a phone → remove from the pool → change to shared → delete the pool | the phone's scope changes per LIST-19 | H | G:admin, E:przeniesienia, E:sciezki |
| ADM-09 | admin | `/settings/farm`: every section; change → save → reload → restore | the value survives a reload; a key outside the registry rejected | H | G:admin-logs-settings, J:server/settings, J:web/farm-settings |
| ADM-10 | tester | `/settings/farm` | read-only; `PATCH /settings` 403 | M | G:admin-logs-settings, E:uprawnienia |
| ADM-11 | an admin hides a tab (`nav.hidden`) | a tester refreshes | the tab disappears from the bar; the API still works (it's tidiness, not access control) | L | E:sciezki (API), J:web/nav-items |
| ADM-12 | an admin closes sign-up after rolling out the team | `auth.signup.enabled` = false | see AUTH-10 | H | J:server/signup |
| ADM-13 | admin | `cleanup.keepInstalled` / `keepRunning`, `apps.pinned`, `apps.openUrlDefault` | cleanup and the Apps tab respect the lists | M | J:server/cleanup, J:server/ios-session, J:web/device-control |
| ADM-14 | admin | `/audit`: a person filter, event-type, date-range, phone-number; "Show technical requests" | the right rows; the event labels translated | M | G:admin-logs-settings, J:server/audit, J:web/audit-log |
| ADM-15 | tester | `GET /audit` | 403 | H | E:uprawnienia |
| ADM-16 | feedback from SES-12 | `/feedback`: filter, "reviewed" and back | the state changes both ways | L | G:admin-logs-settings, J:web/feedback |
| ADM-17 | admin | expanding a role in "Roles reference" | the permission description matches `ROLE_PERMISSIONS` | L | G:admin, J:web/roles-reference |

## 12. API tokens and automations

| ID | preconditions | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| TOK-01 | tester | `/settings/tokens` → title → "Create" | the secret shown once (with a prefix), no longer on the list; only a hash in the database | H | G:tokens-adb-keys, J:server/tokens, J:web/api-tokens |
| TOK-02 | TOK-01 | `curl -H "Authorization: Bearer …" /api/v1/devices` | a list as for the account; `lastUsedAt` updated | H | E:uprawnienia, G:tokens-adb-keys, J:server/tokens |
| TOK-03 | a tester's token | `/audit`, `POST /user/tokens`, listing and revoking tokens with a token | refusal — a token doesn't manage tokens or go beyond its owner | H | E:uprawnienia, J:server/tokens |
| TOK-04 | a token issued in team A | the owner moved to B | the token sees B, not A | H | E:przeniesienia |
| TOK-05 | — | "Revoke" | the token stops working immediately | H | G:tokens-adb-keys, J:server/tokens |
| TOK-06 | — | a token past its expiry / a deactivated account | refusal | H | J:server/tokens |
| TOK-07 | a CI automation | takeover → commands → release with the token alone | a cycle as in SES-01; a `POST` with a JSON header and no body doesn't end in 400 | M | E:uprawnienia (takeover as viewer), — (full cycle with a token) |
| TOK-08 | viewer | `/settings/tokens` | available (a token = the same permissions as the account) | L | G:tokens-adb-keys |

## 13. Language, theme, layout

| ID | preconditions | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| UI-01 | EN | every admin, tester, viewer screen | no Polish interface text; server error messages translated | M | G:i18n, G:bookings, G:admin, J:web/server-errors |
| UI-02 | — | switch to PL → reload → back to EN | the shell and lists translated, the choice survives a reload | M | G:layout, G:i18n |
| UI-03 | PL | the Android/iOS control screens | no hard-coded English | L | G:i18n |
| UI-04 | — | dark theme → reload → light; "System" | a class on the document, persistent; System follows the OS | L | G:layout, J:web/motyw |
| UI-05 | admin | width 1024/1280/1440/1600/1920 px | no tab cut off; the overflow under "More ▾", the active one marked | M | G:layout |
| UI-06 | every role | the navigation bar | the admin all tabs, others without the admin ones; an unknown path → the list | M | G:layout, E:interfejs, J:web/nav-items |
| UI-07 | phone/tablet (narrow screen) | the list and the control screen | usable, with no horizontal page scroll | L | — |
| UI-08 | keyboard | Tab navigation across the list, forms, dialogs | everything reachable, focus visible | L | — (observation from the plan: expanding a pool is a clickable `div`) |

## 14. Failures and edge cases

| ID | preconditions | steps | expected result | Pr | automation |
|---|---|---|---|---|---|
| FAIL-01 | an active session | **USB unplug** | a "Device disconnected" overlay, after 15 s back to the list, the phone released; online once plugged back in | H | J:server/polaczenia, J:server/device-state-recovery, R |
| FAIL-02 | an active session | loss of adb (debugging disabled, the transport hung) | "Connection lost", a 60 s countdown, a recovery attempt in the log | H | J:provider/reconnect, J:server/polaczenia, R |
| FAIL-03 | an active session | restarting the phone from the UI (AND-05) and from the button on the phone | the session continues / ends predictably, the preview comes back | H | J:web/device-control, R |
| FAIL-04 | an iPhone in a session | USB unplug | today: looks like "offline" (the iOS provider doesn't publish `removed` — test plan §6/7) | M | R |
| FAIL-05 | a session with no activity | waiting until 2 min before `SESSION_TIMEOUT_MINS` | a "Session about to expire" dialog with a countdown; "Stay" extends it | H | R |
| FAIL-06 | FAIL-05 with no reaction | waiting until the end | the session expires, the phone cleaned up and released, **the control stream closed** (WS 4001); on the list "The session for … has ended" | H | J:server/session-activity, R |
| FAIL-07 | a session in window A | takeover of the same phone in window/tab B | window A: "The device was taken over elsewhere", control from A doesn't work; the preview window: "This session was closed…" | H | J:web/device-screen (partial), R |
| FAIL-08 | an active session | release (by any route) with a "Separate window" open | the separate window loses control (otherwise it would control a given-up phone) | H | J:server/devices (`zwolnienie rozłącza widzów`), R |
| FAIL-09 | the provider stopped | takeover, release, tabs | takeover/release work, the tabs show an error instead of a blank; the phone offline after 15 s with no heartbeat | H | J:server/artifacts, J:server/cleanup, G:device-control-android (error states on dummies) |
| FAIL-10 | a server restart | `farm.sh restart server` mid-session | the phones' state restored from Redis snapshots; a fresher announcement not overwritten by an older snapshot | H | J:server/device-state-recovery, R |
| FAIL-11 | Redis or Postgres unavailable | `/healthz`, `/readyz` | a `degraded`/error state readable; the farm supervisor brings the service back up | M | J:server/health |
| FAIL-12 | release failed | "Release" on failure | "Could not release {serial} — it stays busy…"; the phone comes back after the inactivity timeout | M | — |
| FAIL-13 | a session > 8 h (`alerts.sessionHours`) | — | a `session_stuck` alert for the admin | M | J:server/device-alerts |
| FAIL-14 | two provider-ios instances | starting the second | no hijacking of the iPhone's routing by the old instance (test plan §6/2–3) | M | R |
| FAIL-15 | a phone is held, an admin changes its pool | see SES-15 | | H | E:przeniesienia |

---

## Gaps: high-priority scenarios with no E2E automation

"No automation" = they're in neither `packages/e2e` nor `packages/gui-tests`
(at most a unit test and/or a manual one). Ordered by risk: first what could
leave someone else's phone in the wrong hands or lock the farm, then loss of
work, then the rest.

| # | scenario | why it's dangerous | today | what would help |
|---|---|---|---|---|
| 1 | **FAIL-06 / FAIL-08** — expiry or release closes the control stream (WS 4001) | an open window would control a given-up phone, including someone else's session | J (the provider is called), R | GUI on hardware (`@hardware`): release via the API, verify the preview window loses control |
| 2 | **BOOK-12** — taking over a phone at the reservation start | a reservation with no effect, or the phone taken from the wrong person | J (scheduler) | `packages/e2e`: a reservation starting in ~1 min on a dummy, takeover by someone else, polling until the session passes to the booker |
| 3 | **SES-11** — closing the tab releases the phone | a hanging `busy`, the phone locked until the timeout | R | GUI: takeover, `page.close()`, check the API |
| 4 | **SES-06** — forced release by an admin from the list | the only emergency route to unlock a phone | J, R | GUI on a dummy: an admin releases a tester's session from the list |
| 5 | **FAIL-07** — takeover in a second window | two windows controlling one phone | J (partial), R | GUI: two contexts of the same account |
| 6 | **ADB-06/07** — remote ADB: enabling, `adb connect`, the port closed after the session | an open ADB port after the session = full access to the phone from the network | J, R | `@hardware` + `adb connect` from a test machine |
| 7 | **FAIL-05/06** — inactivity warning, "Stay", automatic release | loss of work, or a phone held indefinitely | J (server), R | GUI with a short `SESSION_TIMEOUT_MINS` on a test farm |
| 8 | **SES-16/17** — post-session cleanup (APK, accessibility, VoiceOver) | the next person gets someone else's apps and settings | J, R | `@hardware` |
| 9 | **FAIL-01/02/03** — USB unplug, loss of adb, restart | a phone "busy" with no owner, a lost session | J, R | manual/hardware only; possibly injecting `mdf:device:transition` events into Redis for a dummy |
| 10 | **AUTH-09/10** — sign-up open/closed on a live farm | open sign-up is access to the shared pools for anyone on the network (on by default!) | J | `packages/e2e`: signup with sign-up open and closed, restoring the setting |
| 11 | **ADM-04** — super-admin protection | takeover of a fully-privileged account | J (`server/tests/super-admin.test.ts`, gap fixed 2026-11-07) | `packages/e2e`: a super-admin account + a matrix of admin actions over real HTTP |
| 12 | **AUTH-17** — password reset by code (the whole journey in the UI) | someone with no account access gets locked out, or the code works twice | J | GUI: the admin generates a code, the user resets |
| 13 | **AUTH-22/23** — token refresh and login-session expiry | being logged out mid-work on a phone | — | GUI with a short `JWT_ACCESS_TOKEN_EXPIRY` on a test farm |
| 14 | **LIVE-01/03** — live preview over HTTPS from another machine | a farm with no preview is useless for people off the Mac | `@hardware` (localhost), R | `@hardware` with `GUI_BASE_URL=https://<ip>` |
| 15 | **ART-09** — password redaction in the action log | passwords in artifacts visible to the session owner and the admin | J, R | `@hardware` |
| 16 | **TOK-07** — the full token-automation cycle (takeover → commands → release) | CI leaves phones occupied | E (partial) | `packages/e2e`: the cycle with a token on a dummy |
| 17 | **LIVE-04** — the stream ticket, one-time and valid 60 s | a ticket leak = previewing someone else's screen | — | a server test for `stream-ticket.service` (GETDEL) + `packages/e2e`: a second use of a dummy's ticket |
| 18 | **BOOK-14–16** — reservation series on a live farm | double bookings, uncancelled future slots | J | `packages/e2e` |

## Notes from running `packages/e2e` (2026-11-07)

- After switching to dedicated accounts (`e2e-<run>-admin` via `registerUser`)
  the full run is green: 5 files, 138 tests. The only scenario fix outside
  login: `interfejs.test.ts` was looking for an `input[type="email"]` field,
  while the login form — ever since login-by-username — has `type="text"`
  (`#login-email`); that was a test bug, not an app bug.
- A few scenarios pass "empty" when data is missing: `widocznosc` (someone
  else's session artifact — it comes out when there's no artifact on the farm at
  all), `widocznosc`/analytics and `/users` (they come out on a 403). Worth
  replacing them with data set up by a fixture, as `packages/gui-tests` does.
- `uprawnienia.test.ts` writes the farm setting `alerts.enabled`; it now
  restores the previous value after the run. `sciezki.test.ts` does the same
  with `nav.hidden`. Both write to the **real** farm settings — don't run them
  while an admin is changing settings.
- For the owner to assess (not a bug confirmed by a test): self sign-up accepts
  a password from 8 characters with no "obvious passwords" policy
  (`signupSchema`, `minLength: 8`; `signup.test.ts` enforces this), whereas
  password change, reset, and admin-created accounts require ≥ 12 characters and
  the policy. With sign-up open by default, these are the weakest passwords on
  the farm.
