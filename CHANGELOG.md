# Changelog

What each version brings - written for someone updating the farm who wants to
know what to expect. Technical details and the reasons behind decisions live in
the commit messages; here what counts is what you see in operation.

Format: newest first. The whole farm has one version, because all parts deploy
together.

## v0.7.4 - 2026-12-30

- **Fixed:** the user list stopped at 100 accounts, so anyone past the first
  hundred could neither be seen nor found with the page's search. The list now
  shows every account. `GET /api/v1/users` also takes `q` (server-side search
  by name or email), `page` and `limit` (1-500), and returns `total` and
  `totalAll`.
- **The user list has pages.** Search runs on the server over every account
  ("Found 7 of 1,284"), "Per page" offers 50 / 100 / 200 / All (remembered in
  the browser), and page buttons sit under the table. A new search starts from
  page 1.

## v0.7.3 - 2026-12-28

- **Security:** the device event stream (`GET /api/v1/events/devices`, SSE)
  sent every phone's status changes to every signed-in account - including
  another team's phones and phones in quarantine. It now follows the same rule
  as the device list, reads role and team from the database on every event (a
  team move applies at once), and closes the stream of a deactivated account.
- **Security:** a device serial from the request path can no longer steer the
  server's requests to the provider APIs (an encoded `../` used to reach other
  provider routes). Serials are checked on the way in (400 `invalid_serial`) and
  encoded in every provider URL; the provider API checks serials and session ids
  itself too. The last adb calls that went through a shell now pass arguments
  directly, and a crafted ADB key can no longer make the key parser backtrack
  for seconds.
- **Security:** the Android provider no longer passes user- or phone-supplied
  values through a shell. Removing a port forward/reverse, pulling/pushing files
  and opening DevTools ran `adb` via `/bin/sh`, so a crafted spec, file path or a
  DevTools socket name chosen by an app could run commands on the farm machine.
  Forward/reverse specs are validated (`tcp:<port>`, `localabstract:<name>`,
  `jdwp:<pid>`), and a reverse can no longer point the phone at the farm
  machine's own services (adb server, Postgres, Redis, the provider APIs).
  Uploaded file names can't escape the temp directory.
- **Taps visible in screen recordings (Android).** While recording, the phone's
  own "Show taps" is on, so every touch appears as a dot in the clip - from the
  farm, Appium or a finger. The previous value is restored when the recording
  stops or ends on its own, and in the session cleanup (also after a provider
  restart mid-recording). People who keep "Show taps" on for themselves keep it.
- Farms without internet: `ops/bundle.sh <tag>` builds an **offline bundle** on a
  machine with internet (code with git history, installed dependencies, built
  packages, DevTools frontend), and `ops/deploy.sh --bundle <file>` deploys it
  with the usual backup, health check and automatic fallback - no npm registry or
  GitHub needed on the farm. See docs/en/versioning.md.
- "Full DevTools" works without internet on the provider: it serves the DevTools
  frontend from disk (shipped in the offline bundle, or fetched with
  `ops/fetch-devtools-frontend.mjs`), falling back to the newest copy on disk when
  the phone's exact version isn't there.
- Postgres and Redis containers restart on their own (`restart: unless-stopped`)
  after a Mac reboot or a Docker restart, so the server no longer stays down with
  `ECONNREFUSED :5433`. Docker Desktop itself must start at login.
- Deploy's health check reads the server port from `.env` instead of assuming
  28001, so a farm on another port deploys too.
- `farm.sh stop` waits for every port of a service (the server's certificate
  page too), so a quick `start` no longer dies on `EADDRINUSE :28099`; a busy
  certificate port no longer takes the server down either.
- The iOS provider no longer crashes when go-ios, iproxy or ffmpeg is missing -
  it logs the error and keeps running.
- The first jump from an old version without `deploy.sh` is documented step by
  step, including the database migrations and the `var/` certificates.
- Quieter logs: the supervisor's `/healthz` checks are no longer logged (only
  warnings and errors), and `farm.sh` rotates any log over 50 MB
  (`MDF_LOG_MAX_MB`), keeping three previous files.
- The artifacts list shows line counts in the farm's UI language, not the
  machine's locale (an English UI on a Polish Mac showed "9098", not "9,098").
- Dependencies updated, including zod 4, vite 6.4, react-router 7.18,
  @fastify/static 11 and @fastify/swagger-ui 6; the unused bullmq is gone. No
  action needed on update.

## v0.7.2 - 2026-11-13

- The DevTools tab gets a **"Full DevTools"** button: the real Chrome DevTools
  (Elements with the full live tree, Console, Network, Sources with breakpoints)
  for the page in the phone's WebView, in a new browser tab - no adb or cable,
  one click, also on a farm without HTTPS. It takes the WebView's single DevTools
  connection over from the farm inspector, which comes back by itself once the
  DevTools tab is closed. Only the person holding the phone can open it. The
  provider needs internet access the first time a WebView version is opened.
- A session that expires from inactivity now releases the phone right away.
  Before, the countdown reached 0:00 but the phone stayed held (and the Android
  screen stuck on "0:00") for up to five more minutes; now the screen returns to
  the device list with a note that the session expired.
- The WebView inspector no longer leaves stale port forwards on the phone
  (visible in Remote debug → Port Forward as `webview_devtools_remote_…`) after
  the app's WebView goes away or the provider restarts.

## v0.7.1 - 2026-11-12

- Logging out now gives back every phone you were still holding. Before, a
  phone you left without pressing Release stayed "busy" after logout, and on
  logging back in you could not get to your own device until the idle timeout.
- The DevTools Storage panel is easier to read: each key sits above its value
  in a separate box (long tokens wrap or scroll), empty values are marked, and
  cookies show their domain and flags (Secure, HttpOnly, SameSite).
- The web panel has a proper browser-tab icon again (the favicon file was
  missing), plus an icon for adding the farm to a phone's home screen.

## v0.7.0 - 2026-11-12

- The phone's DevTools tab (previously "Web DOM") grows into a small in-farm
  DevTools: alongside the DOM tree and element details it now has a **Console**
  and a **Storage** panel. Console shows the WebView's console messages and
  uncaught errors and lets you run a line of JavaScript in the page; Storage
  shows localStorage, sessionStorage and cookies, with one click to clear them -
  handy to reset a WebView between tests. For deep debugging, chrome://inspect
  over the remote-ADB bridge still gives the full native DevTools.

## v0.6.0 - 2026-11-12

**Android**

- New "Web DOM" tab: inspect the DOM of a debuggable WebView on the phone, the
  way Chrome DevTools does - without leaving the farm. In "Pick" mode a click on
  the preview selects the element under it; or browse the whole page as a DOM
  tree with a filter box, copy the tree, and click a node to reveal it (picking
  and the tree stay in sync). For the selected element you see its text, styles,
  computed styles, box model, attributes and its accessibility (computed role and
  name, like a screen reader sees). "Control" mode keeps taps and swipes driving
  the phone, so you can first navigate to the screen you want - and when a
  WebView appears it is picked up automatically. Works for WebViews built as
  debuggable (and for Chrome).

**iPhone**

- A faster live preview: the phone's native H.264 video over USB (CoreMediaIO),
  higher frame rate where the hardware allows. MJPEG stays the default (smooth on
  all hardware); turn on H.264 with IOS_VIDEO=1.
- Navigate the screen's elements from the keyboard: arrow keys step through
  elements in accessibility order, Enter/Space activates, Home/End jump to the
  first/last, and the element's VoiceOver description is shown and read aloud.
- VoiceOver shortcuts (Ctrl+Option+…) typed on your keyboard reach the phone;
  phone audio works right after installing an app, and VoiceOver turns it on.
- Steadier preview: WDA no longer freezes during the fast preview or after a USB
  power glitch, the Mac is kept awake while the farm runs (WDA stopped dying
  overnight), and gestures no longer wait for an animation to finish.
- The action log no longer slows gestures down and doesn't pull the UI tree by
  default; the iOS stream address without a host now takes the page's host.

## v0.5.5 - 2026-11-07

- iPhone: "Open URL" with a link to an app that isn't installed now says "No app
  on the phone can open this address", as on Android. It used to show the raw
  iOS system error.

## v0.5.4 - 2026-11-07

A fix to v0.5.3, found while checking it on a phone.

- "Dump UI tree" and the accessibility audit right after taking a phone (while
  the action log is still starting) no longer fail, and no longer switch off the
  action log's element-name reader. The log then recorded actions without the
  names of what was tapped.

## v0.5.3 - 2026-11-07

**Security**

- The providers' internal API (28003 Android, 27905 iOS) answered anyone on the
  network, with no login: through it you could run a command on a phone,
  install an app, read SMS messages and the clipboard, bypassing the farm's
  accounts and permissions. It now answers only this machine (the server). The
  phone image works as before - it has separate ports and one-time tickets.
- **After updating:** the server and the providers must run on the same machine
  (as every farm does today). An iOS provider on a separate Mac is no longer
  supported.

**Notifications**

- A notification stays while you hover over it or move to it with the keyboard,
  so you can finish reading the error's reason.
- The same error clicked several times is one notification with a counter (×3).
- Screen readers also announce the first notification after the page loads.
- On a phone, notifications span the full width, above the system bar.

**Accessibility**

- "Dump UI tree" works with the action log on. It used to return an empty
  screen or the previous dump's screen, because Android allows one connection
  to the tree at a time and the action log held it. The accessibility audit
  reads the tree the same way, and when the phone won't hand it over it says
  so, instead of showing "0 issues".

**Releases**

- Every version carries its description of changes in the tag
  (`git show v0.5.3`) and on GitHub's Releases page. `ops/release.sh` won't
  release until the CHANGELOG.md entry is written (docs/en/versioning.md).

## v0.5.2 - 2026-11-07

Fixes to farm settings, opening a URL on the phone and error messages.

**Security**

- "Open URL in browser" on Android: the URL reached the phone's shell unquoted -
  an apostrophe broke the command, and a crafted URL could run any command on
  the phone. The URL is now always a single argument.
- `javascript:`, `file:` and `data:` URLs are rejected (UI and server).

**Opening a URL**

- `example.com` gets `https://` automatically (also on iOS, where the browser
  rejected it with its own bubble), while app links (`myapp://…`, `market://…`)
  stay unchanged. An invalid URL shows a message under the field.
- When no app on the phone can open the URL, you see it plainly.

**Messages**

- Browser `alert()` pop-ups replaced with notifications in the app's style,
  carrying the server's reason instead of a generic "failed".
- A failure to load a phone shows its reason; "not found" only for a 404.
- The announcement appears right after settings are saved.

**Farm settings**

- New switches: SMS reader and crash collection (until now API-only).
- Saving sends only the settings you changed - it no longer overwrites another
  admin's changes; returning to the default leaves no stored copy.
- A rejected save names the field it is about.
- Turning alerts off closes the ones already open (the list no longer freezes
  on the dashboard).
- The default URL in "Open URL" also appears after a page refresh.

**Tests**

- Full coverage of settings: each of the 22 keys (values, bounds, permissions)
  and the effect of each; a new setting without an effect test fails the suite.
- GUI tests restore the farm settings after every run.

## v0.5.1 - 2026-11-07

Fixes to the v0.5.0 deployment mechanism - deploy this version instead of
v0.5.0.

- `farm.sh` also starts services from a path containing a space. Releases live
  in "Application Support", so the first v0.5.0 deploy didn't come up
  (`deploy.sh` reverted to the previous version by itself - the safeguard
  worked).
- The release is built without the turbo cache, so `/healthz` always reports
  that release's commit.

## v0.5.0 - 2026-11-07

A new look, security fixes and - for the first time - a deployment you can roll
back. **After updating:** from this version on, the farm is updated with
`ops/deploy.sh <tag>`, not `git pull && ./ops/install.sh`
(docs/en/versioning.md). On the Mac with iPhones, run the first deploy once with
`MDF_SERVICES="server provider provider-ios"`.

**Security**

- An admin can no longer take over a super-admin account (set its password or
  reset code), deactivate or delete it, or grant the super-admin role to
  themselves or a new account - only a super-admin can do that.
- The dashboard shows alerts only about phones the person can see; previously a
  tester saw serials and models of phones in quarantine and in other teams'
  pools.
- Self-registration requires the same password as everyone else: at least 12
  characters, not on the list of obvious ones. Existing shorter passwords still
  work for signing in.
- Admin screens typed into the address bar send a non-admin to the home page.

**Look and feel**

- New "Device Gallery" theme: muted colors with a petrol accent, new typefaces,
  consistent colors on every screen.
- Device list: platform (Android/iOS) and OS version filters.
- Header: tabs that don't fit go under "More".
- A disconnected phone shows an overlay with the reason (unplugged / restart)
  and returns to the list shortly after; a restart started from the panel no
  longer ends the session.
- The English interface no longer shows Polish messages (server errors,
  accessibility audit results, the Files/Shell/Logcat/Remote debugging tabs),
  and vice versa.
- A viewer no longer gets panels and forms they can't use anyway (phone tools,
  booking).
- The dashboard labels iOS versions as iOS, not "Android".
- The Accessibility tab shows a message with a retry on a read error instead of
  an endless "Loading…".

**Phones**

- The iOS Inspector no longer ends in "Action failed" on a crowded screen (the
  UI tree fetch limit is 30 s instead of 8 s).
- The connection state after a phone restart is recorded correctly
  (disconnected vs. hung) - previously chance decided.
- A malformed ADB key gives a readable error instead of "Internal Server Error".

**Deployment and tests**

- `ops/deploy.sh` builds a release next to the running farm, backs up the
  database, migrates and switches over; if the new version doesn't come up, it
  reverts to the previous one by itself. `ops/rollback.sh` goes back to the
  previous version in seconds.
- `pnpm check` makes sure a migration doesn't break the previous version
  (`db:safe`).
- `farm.sh` remembers the list of services - a restart no longer skips the iOS
  provider.
- Playwright GUI tests (`pnpm test:gui`), `pnpm e2e` works again (its own
  accounts), a test plan and a scenario catalogue in `docs/`.
- README with screenshots and a recording of the app in action.

## v0.4.3 - 2026-09-10

A release about leaving the phone screen, the Tab key and a clearer release
dialog.

**Leaving the device screen**

- Leaving the control screen through the tab bar (rather than "Back"/"Release")
  now shows the same release dialog as those buttons - with a rating and a
  comment - instead of silently handing the phone back. After confirming, the
  farm goes where you clicked, not always to the list; cancelling keeps you in
  place.
- Closing or refreshing the tab while holding a phone warns with the browser's
  native prompt before the page goes away.

**Keyboard**

- With the preview active, Tab now moves between fields of the app ON the phone
  instead of jumping focus to the browser. Leave the frame with the keyboard
  using Shift+Tab; system shortcuts (Alt+Tab / Cmd+Tab) work as usual.

**Release dialog**

- Clearer: rating stars centered and larger, with a preview of the rating under
  the cursor; more room for the comment; and the dialog itself slightly wider.

## v0.4.2 - 2026-09-10

A release about restarting the device, uploading apps and cleaning up after a
session.

**Device restart**

- Tools has a Restart button with a mode choice: system (normal), recovery and
  bootloader. Recovery and bootloader warn that the phone leaves Android and
  won't come back on its own - it has to be recovered by hand.
- After a restart the preview no longer freezes on the last frame: it shows
  "Restarting…", and when the phone is back it resumes the stream by itself (on
  the new port it gets on return) and the image comes back. Along the way,
  recovering the preview after any drop is fixed - not only after a restart,
  but also after the phone briefly disappears or a network blip.

**Installation and files**

- Uploading an APK (and files to the phone) works - previously it bounced off a
  415 error on the server before the file ever reached the phone.
- A failed installation now shows in the app's dialog, not in the browser's
  native pop-up.

**Cleanup after a session**

- New "Apps not to uninstall" list: a package on it stays after release, even
  if it was installed during the session. Separate from "do not close".
- Package lists in settings accept Enter - each package on its own line, as
  they should (previously Enter lost the new line).

## v0.4.1 - 2026-09-10

A fix release with small improvements: controlling a phone requires holding it,
the device list stops losing model/version/resolution, and with TalkBack the
farm offers to listen through the speakers.

**Security**

- Commands sent to the phone through the API (typing text, keys, shell, file
  operations, remote ADB, restart and similar) now require holding an active
  session on that device - permission and visibility alone are no longer
  enough. Previously someone with the permission could send input or commands
  to a phone held by someone else: the preview (scrcpy) was guarded by the
  stream ticket, but "blind" HTTP commands bypassed it. An administrator still
  works without taking over, and taking over, releasing, management, APK
  installation and the stream ticket work as before.

**Device list**

- Model, Android version, SDK and resolution no longer disappear from the list
  when a read from the phone briefly fails. Previously a single failed read
  (e.g. on a busy phone while connecting) wiped the collected data for good -
  the phone stayed without version and resolution until unplugged. Now the
  provider fills in the gaps over a few heartbeats, and the server doesn't
  overwrite good values with blanks; phones recover the full set on their own.
- Who holds a device shows as a badge with the login (a chip with a person
  icon), clearly distinct from the neighbouring "Release" - previously both
  looked like colored text and were easy to confuse in the admin view.

**Accessibility**

- Turning TalkBack on with sound off offers to turn on listening through the
  speakers ("to hear what the reader reads aloud") - the reader turns on
  regardless of the choice. When turning TalkBack off, if that offer turned
  listening on, the farm offers to turn it off; sound enabled for another
  reason is left alone.

## v0.4.0 - 2026-09-09

A release about clearer fleet analytics, telling phones from tablets across the
whole farm, and a richer and safer session view - plus tools for files and the
clipboard on the phone.

**Analytics and dashboard**

- The dashboard now tells you what state the fleet is in, not just how many
  sessions there were: fleet composition (how many phones, how many tablets,
  how many online), fleet health, median and p90 session time, and the
  percentage of capacity used.
- The time range is chosen with a selector, so the same numbers can be viewed
  for the last day, week or longer. Added the percentage of sessions ended by
  timeout, and retired devices are counted separately. The not-very-useful
  "peak hours" are gone.
- Empty states and data types on the dashboard are tidied up - an empty chart
  says there's nothing there instead of looking like an error.

**Phone or tablet - across the farm**

- The farm recognizes whether a device is a phone or a tablet (from its
  characteristics and screen density) and shows it on the device list, in the
  Top devices ranking and on the dashboard.
- Top devices got an OS column and a phone/tablet marker, and Top users shows
  time in minutes instead of raw seconds.

**Session view and device tile**

- The device tile is richer and more consistent: the installed app's version and
  variant (versionCode), the Wi-Fi SSID and an "Install APK" button. The app
  list is clearer.
- The tools panel is tidied up - layout, screenshot, orientation and consistent
  switches in one place.
- A screen protected by the app (FLAG_SECURE) gets a clear badge, and an empty
  tree dump a warning, instead of looking like a failure.
- A safer on-screen keyboard, device release dialog and Polish labels in the
  session view. Screen recordings are saved in the phone's aspect ratio and
  with a lighter bitrate.

**Phone preview (separate window)**

- The preview fills the window's full height - the back arrow moved above the
  tabs, leaving more room for the phone screen.
- The preview color filter (e.g. color inversion, grayscale) is computed with
  WebGL - no flicker and more faithful than before - and the screen corners
  follow the phone's shape.

**Automatic screen check (accessibility)**

- The audit now examines the app visible on top, not the window that happened
  to hold focus - previously, with a protected screen or just after switching,
  it could describe a background app. The result shows which app was checked.
- It also takes the current screen state, not the one before the last
  navigation - previously, without clicking the preview, the audit showed "the
  previous screen".
- A protected screen (FLAG_SECURE) that can't be read says so plainly, instead
  of a false "nothing found".
- Two new checks: contrast of icons and graphics that carry content (WCAG
  1.4.11, separate from text contrast), and a label stuffed into an input
  field's description (TalkBack won't read it - it needs a hint or a label next
  to it, WCAG 4.1.2).
- Under the audit description you can expand "what the check covers" - all
  checks grouped, with WCAG references.

**Sessions - expiry**

- Before a session expires from inactivity, a warning with a countdown appears,
  and active work keeps the session alive (keepalive). The server enforces the
  inactivity limit on the client side.

**Consistent confirmations**

- Native browser pop-ups ("confirm") are gone - confirmations (uninstalling,
  deleting a file, forced release, retiring a device) now look the same
  everywhere, in the app's dialog.

**Files on the phone**

- A clearer file browser: icons by type, a clickable path breadcrumb, folders
  on top, natural sorting and actions on one line.
- `/sdcard` and linked directories show their contents, not just the link.
  Downloading files works (with a token), including names with spaces -
  previously it ended in "file not available on site".

**Phone clipboard**

- Reading the clipboard goes through scrcpy, falling back to the last value
  caught during the session. Limitation: it catches a clipboard changed during
  an active preview - not text copied earlier or in the foreground app (that's
  an Android/One UI restriction, not the farm's).

**Artifacts and action log**

- The session artifacts list shows the device name next to the serial. The
  action log has a millisecond timestamp at the start of each entry and
  unified (English) keys.

**Usage log**

- Events now have human names instead of raw keys and HTTP routes, and the
  details are a sentence (duration, removed packages, connection state), not a
  JSON dump. Dates include the year, "System" instead of a dash for farm events.
- By default only meaningful events are shown; raw technical requests (one per
  typed character) are hidden behind a switch, and consecutive identical
  entries collapse into one with a counter - the end of the flood that drowned
  what mattered.
- The "Who" column shows the login name (the address in a tooltip), and the
  phone's own name next to the serial. "Data left the device" events
  (clipboard, files, recordings, screenshots) are highlighted - the heart of
  the trail when testing hardened apps. Filtering stays fast as the log grows.

**Management and accounts**

- Users in management can be filtered by name or e-mail address. The parameter
  label and the message about spaces use the identifier field's name, so it's
  clear what they refer to.

**Compatibility**

- IP address and launcher detection work without `grep -P` - the phone's
  toybox doesn't have it, and previously those reads could stay silent.

## v0.3.0 - 2026-09-08

A release about a big new feature - the session action log - and about
managing devices and accounts: self-registration, releasing and retiring
phones, the farm over https without a domain, and a richer screen preview.

**Session action log** (new)

- The farm can record what a person did on the phone: where they tapped, what
  they typed, where they scrolled. Each tap gets the name of the element hit
  (e.g. "Sign in"), read from the screen tree. OFF by default - an
  administrator turns it on in Farm settings, because the log carries typed
  text and the tester should know the session is being recorded.
- Text typed into password fields can be hidden with a separate switch (off by
  default - a test farm should see everything). Note: on-screen PIN keypads
  are ordinary digit buttons, so this doesn't hide them.
- Element names are computed by a daemon with a persistent connection to the
  phone screen - pushed like scrcpy, without installing an app. Without it,
  only the coordinate trail remains.

**Accessibility**

- An automatic check of the screen for accessibility barriers, computed from
  the tree dump and a screenshot - with nothing installed on the phone. It's a
  sieve for the obvious, not a certificate.

**Device management**

- An administrator releases someone else's phone straight from the list -
  without opening the device - when someone left it taken.
- A permanently unplugged phone can be retired from the list (offline →
  "Retire"), and plugging it back in brings it back by itself. Retired devices
  sit under a separate "Retired" tab with a "Restore" button. Session history
  is kept.
- Releasing and session expiry also close an open preview window - previously
  you could keep clicking a phone already handed back in the separate window.
  After a session ends, both windows go to the list with a "session expired"
  message.
- A phone is named straight on the list, without taking the device (and so
  without post-session cleanup for a purely descriptive action).

**Session artifacts**

- The artifacts screen groups by session or person and filters (type, person,
  search) - instead of one growing list in which nothing could be found.

**Accounts and registration**

- You can create an account yourself and sign in with a name or address. An
  administrator closes registration with one switch when the network stops
  being trusted.
- An administrator sets a password for someone who forgot theirs, and deletes
  accounts - their name and address then return to the pool.
- The administrator can change the sign-in field label ("Name") to their own
  (e.g. "Login", "Identifier") in farm settings - for the whole sign-in and
  registration form.
- An account name can't contain spaces: the form says so plainly, instead of
  the browser's vague message.

**The farm over https without a domain**

- A certificate issued for an IP address - no domain, DNS entry or network
  administrator approval needed. New people get one address: a page with the
  certificate and instructions. The stream address can be served through a
  reverse proxy with TLS.
- When the browser doesn't offer WebCodecs, the farm talks about the address
  (entering over plain http), not about an "unsupported browser".

**Screen preview**

- The preview simulates what a screenshot doesn't capture: color inversion,
  color correction and grayscale - with an explanatory dialog and the change
  visible immediately. The image is clipped to the screen's shape (rounded
  corners, camera cutout) and says plainly what it doesn't show. Switches no
  longer change the image size.

**Bookings**

- A booking calendar with a grid and range selection by dragging.

**Phones and connection**

- A watchdog agent on the phone restarts `adbd` by itself when adb goes silent
  - a host that lost adb has no way left to send the repair command.
- The farm measures symptoms of connection problems and tries to recover a
  phone with a hung transport by itself. A separate alert for a phone waiting
  for debugging approval - that's a visit to the screen, not to the cabinet.
- The provider's network-visible address is detected automatically (skipping
  Docker bridges and tunnels) and announced live after a network change. A
  Pixel's empty eSIM no longer counts as a SIM card.

**List and small things**

- Offline phones can be hidden with a switch, remembered per account (not in
  the browser), by default according to role. The role and its picker show a
  description of what it allows.
- The farm version and maintenance message are visible before and after
  signing in.
- Leaving the phone screen no longer waits for cleanup, and post-session
  cleanup itself runs in parallel. A failed preview start reports the failure
  instead of waiting forever. Farm settings are split into tabs.
- The "Camera" button in controls opens the camera on every phone - previously
  on Pixel and stock Android it did nothing (it sent a key those phones don't
  handle).
- The action log downloads as a plain text file, without a misleading `.gz`
  that browsers couldn't unpack properly.

## v0.2.0 - 2026-09-06

The first release with a number that means anything. Since 0.1.0 the farm has
gained access control, self-reporting of problems and a way to install on
another machine.

**Access and roles**

- Device visibility based on pools and teams: a pool without a team is shared,
  a team's pool is private, a phone without a pool is visible only to an
  administrator. Someone else's device answers `404`, so as not to reveal what
  is in someone else's cabinet.
- Accounts are created by an administrator - registration from the network is
  closed.
- An existing pool's team can be changed after it is created, and a phone moved
  between pools straight from the Pools screen.
- A role without the right to control (`viewer`) doesn't hit a dead end: it
  doesn't get a link to the device screen, but an explanation and a hint on
  what to ask for.

**Sessions and cleanup**

- A session expires from inactivity, not age. Working in the preview and
  traffic on the ADB bridge also extend it, even though they leave no request
  on the server.
- Releasing a device mutes the phone and closes apps the tester opened - a
  video played in a session no longer keeps playing after the device is handed
  back. An administrator sets the list of apps not to close.
- The same happens on session expiry, takeover by a booking and forced release.
  The phone doesn't know how the session ended - for the next person it should
  look the same.
- An administrator can release someone else's session; previously a phone moved
  during someone's work stayed locked until the inactivity limit.

**Farm monitoring**

- The farm reports phones needing attention by itself: no signal, a flat
  battery (only when the phone isn't charging), overheating, a session held too
  long. The thresholds are settings.
- A provider failure is one alert, not one per each of its phones.
- The `ops/farm.sh` supervisor brings up a service that stopped responding -
  including one that lives as a process but no longer serves phones.
- Usage log: who, on which phone, and what they did.

**Working with a phone**

- Preview in a separate window - just the screen, without the rest of the app.
- Screen rotation says when it failed (because the app on top forces
  portrait), instead of staying silent.
- scrcpy starts with the first viewer, not when the phone connects: a phone
  nobody is watching doesn't encode video.
- The SIM card is visible on the list, together with the carrier and the
  physical/eSIM distinction where Android reports it.

**Installation and versioning**

- `git clone` and `./ops/install.sh` - no app images or artifact registry.
- The server serves the interface: one port instead of two.
- `/healthz` says which version and which commit are actually running.
- The provider reports its version; on a mismatch with the server the farm
  opens an alert.

**Notable fixes**

- A late chunk of log no longer brings down the whole provider process along
  with all phones.
- Closing the browser tab really releases the device.
- A disabled account doesn't give itself away on a wrong password, so the
  response code can't reveal which addresses exist on the farm.
- The people ranking requires a separate permission - previously every role
  could read it, including `viewer`.
- Dark theme works on all screens.

## v0.1.0

The first working version: screen preview through scrcpy, control from the
browser, taking and releasing devices, bookings, session artifacts, remote ADB.
