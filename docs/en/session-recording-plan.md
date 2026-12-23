# Session action log — rollout plan (approach A)

**English** · [Polski](../pl/session-recording-plan.md)

Implements approach A from [session-recording.md](session-recording.md): an
element name from a UI tree dump, in the variant with a **persistent
`UiAutomation` connection** (dump ~100–300 ms instead of 1–5 s). Written so that
the whole thing can be **safely turned on, turned off, and removed** — that is
the overriding requirement, not an add-on.

## Rollout status

- **Phase 0 + 1 — done.** The `provider/src/recording/` module (recorder + registry),
  a hook in `worker.ts:handleInput`, the provider routes `/recording/{start,stop}` and
  the `/artifacts/actions/:sessionId` download, the server functions
  `startActionCapture`/`finishActionCapture` wired into `control`/`release`,
  the `artifacts.actions.enabled` setting (off by default) with a toggle
  in farm settings, downloading from the artifacts list. Tests:
  `provider/tests/recording.test.ts`.
- **Phase 2a — done (element names).** `namer.ts` (hit-testing a coordinate
  against the tree, describing it by `resource-id`/text/description/class, picking
  from a clickable container, no name for empty background). The `ZrodloDrzewa` seam
  in `registry.ts`: the name is an **add-on** — the raw entry goes to disk
  immediately, and the name is appended by a separate line with the same `id`,
  in the background, best-effort (one dump at a time per device). Source for now:
  `dump-uiautomator.ts` (lazy `uiautomator dump`, wired into `index.ts`). Tests:
  `namer.test.ts` + naming in `recording.test.ts`.
- **Password field redaction — done, toggleable (OFF by default).**
  The `artifacts.actions.redactPasswords` setting — off by default on the test
  farm, because it is meant to see everything that was typed; on a shared
  environment you turn it on deliberately. When on, it is fail-safe: text is
  stored in the clear **only** after confirming that the touched field is an
  ordinary text field with no password flag. Every touch invalidates what is
  known about the field (latch `nieznane`→`haslo`/`zwykle`), so touching a
  password field right before typing cannot let a password through in the clear
  before the dump comes back. `namer` recognizes a password field
  (`password="true"`) and a text field (`EditText`), and does not carry a
  password field's text. Redaction works only when naming is on (there is a tree
  source) — without a tree you cannot recognize fields and we behave like phase 1.
  Side effect with a lazy dump: until the dump confirms an "ordinary" field, text
  is sometimes hidden conservatively; with the daemon (2b, tree immediately)
  redaction becomes precise. **Note — what this does NOT catch:** the PIN keypad
  is ordinary digit buttons (`Button "5"`), not a password field — PIN digits
  tapped on screen are still visible from the button names.
- **Phase 2b — done (`UiAutomation` daemon), validated on hardware.**
  `packages/uidump/` (Java, built without Gradle → `vendor/mdf-uidump.jar`) holds
  a single `UiAutomation` connection and returns the tree without `waitForIdle`.
  The `dump-daemon.ts` client uploads the jar, launches it via `adb shell app_process`
  and talks over a `DUMP`/`---MDF-END---` frame; wired into `index.ts` as the
  primary source (the lazy dump stays as a fallback), start/stop in the
  `/recording/*` routes. **Measured on a Samsung Galaxy A34, Android 16 (SDK 36):**
  the daemon comes up in ~0.9 s, dumps **11–77 ms** (versus 1–5 s for the lazy
  one). `namer` and `registry` unchanged. The connection uses the
  `FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES` flag so as not to kill TalkBack.
  - **Known interaction to close out:** only one `UiAutomation` connection can
    exist at a time. When the daemon is running (during recording), `uiautomator dump`
    from the accessibility audit (`/a11y-audit`, `/accessibility/dump`) on the same
    device will clash with it. Ultimately the audit should, at such a moment, take
    the tree from the daemon; for now the audit during a recorded session may fail.
- **Phases 3–4 — to do** (screen transitions, readable playback).

**A thing worth remembering, found along the way:** typing text and key presses
do NOT go through the scrcpy socket (`handleInput`), only through the HTTP routes
`/input` and `/keyevent` (via `input text` / `input keyevent`). That is why
capture happens in **two** places: touches and scrolls are caught by the hook in
`worker.ts:handleInput`, while text and keys are caught by `recordAction` in those
two `api.ts` routes. Both calls are a no-op when the device is not being recorded.

## Overriding principle: an isolated module

Everything built here must satisfy this contract:

1. **Disabled = zero cost and zero impact.** With the toggle off, `handleInput`
   in the worker performs a single "am I recording this serial" check and
   returns. No dump, no process on the phone, no control latency.
2. **Removal = deleting a directory.** All the provider code lives in one
   directory, `provider/src/recording/`. Removing the module means deleting that
   directory, the one hook line in `worker.ts`, a few relay routes in `server`,
   and the entry in the settings registry. Nothing is left behind.
3. **Nothing persistent on the phone.** Approach A **does not install an app,
   does not enable an accessibility service, and does not write to `Settings.Secure`.**
   The dump daemon (below) is a `.jar` file in `/data/local/tmp` launched via
   `app_process` — exactly like `scrcpy-server.jar`, which the farm uploads there
   anyway. "Removing it from the phone" is `rm` of one file; after a phone restart
   there is no trace of it anyway.
4. **No database migration.** `session_artifacts.kind` is a `varchar(20)` with no
   enum (`server/src/db/schema.ts`), so the new `actions` kind requires no schema
   change. The log is a pointer to a file on the provider — the same model as logcat.
5. **It must not bring down the session.** Starting, collecting, and writing the
   log are wrapped in `try/catch` that stays silent on failure — like
   `startLogcatCapture` and `auditDeviceAction`. A recording failure does not take
   the phone away from the tester.

## Toggle and visibility

A single key in the closed `SETTINGS` registry (`server/src/services/settings.service.ts`),
**off by default** — unlike logcat, because the action log carries typed text and
records only after a deliberate opt-in:

```ts
'artifacts.actions.enabled': { default: false, type: 'boolean' },
```

Visibility and retention **come straight from the existing mechanism** — we do
not build a new one: the log goes into `session_artifacts`, so `listArtifacts`
(owner only; an administrator sees everything) and `pruneArtifacts`
(`artifacts.retentionDays`) cover it with no changes.

## Module structure

```
packages/provider/src/recording/
  registry.ts       # per-serial state: start/record/stop; singleton
  recorder.ts       # buffers events, writes the file, returns a pointer
  namer.ts          # hit-test (x,y) against the tree → name; uses a11y-audit.ts
  dump-client.ts    # dump-daemon client (socket via adb forward)
packages/uidump/     # on-device dump daemon (separate artifact, like agent/)
  src/.../Main.java
  build.sh          # javac + d8, no Gradle — pattern from packages/agent
  → vendor/mdf-uidump.jar
```

Changes outside the module — all one-line and reversible:

- `worker.ts:handleInput` — a single `recording.record(this.serial, …)` call.
- `provider/src/api.ts` — the `/devices/:serial/recording/{start,stop}` routes.
- `server/src/routes/devices.ts` — start on `control`, stop on `release`
  (alongside `startLogcatCapture`/`finishLogcatCapture`).
- `server/src/services/artifact.service.ts` — inserting a `kind:'actions'` row.
- `server/src/services/settings.service.ts` — one key.
- `web` — a new log-viewer component (additive, does not touch existing ones).

## Phases

Each phase is separately shippable and separately reversible. After Phase 1 you
already have a working product (what/where/when + typed text); element names are
added by Phase 2.

### Phase 0 — skeleton and kill switch

- Settings registry: `artifacts.actions.enabled` (default false).
- An empty `recording/registry.ts` with `start/record/stop`, where `record` is a
  no-op until the serial is being recorded.
- A hook in `worker.ts:handleInput` — one line, does nothing when the module is off.
- **Effect:** nothing changes in behavior; it can be merged and left dormant.

### Phase 1 — capturing raw actions (no names)

- `recorder.ts`: an event buffer per (serial, sessionId), written to a file on
  stop, returning `{ sizeBytes, eventCount }`. Pattern from `logcat-capture.ts`
  (gzip on the fly, a hard size limit, `zamkniete` rejects late chunks).
- Event: `{ ts, typ: touch|key|text|scroll, akcja, x, y, tekst?, keyCode? }`.
  Coordinates normalized 0..1 (that is how they arrive at `handleInput`).
- Provider routes `/recording/start` `{sessionId}` and `/recording/stop`
  `{sessionId}` → the server calls them on `control`/`release`, passing `sessionId`
  (exactly like logcat).
- An entry in `session_artifacts` with kind `actions`; file download via the
  existing artifacts route.
- Web: a minimal viewer — a list "12:03:41 touch (0.42, 0.78) · typed »janek«".
  Download via the existing artifacts mechanism.
- **Effect:** a full trace of "what the person did" without inference, including
  typed text (including passwords that we sent ourselves). No element names.
- **Reversibility:** the toggle stops collection; removal = deleting the module
  files + the hook.

### Phase 2 — dump daemon (persistent `UiAutomation`) and element names

This is the heart of the "persistent UiAutomation" variant.

- `packages/uidump/` — a small `app_process` program (like `packages/agent`, built
  with `javac` + `d8`, no Gradle), built to `vendor/mdf-uidump.jar`. It holds
  **one** `UiAutomation` connection, listens for `WINDOW_CONTENT_CHANGED`
  and keeps a fresh tree root; on a request over the local socket it returns the
  current hierarchy as XML (the same format as `uiautomator dump`).
- `dump-client.ts` — the provider uploads the `.jar` lazily on the first recording,
  launches the daemon, and does an `adb forward` to its socket; on session stop it
  kills the process. Upload and launch go through the existing `executeShell`/adb.
- `namer.ts` — on `touch`/`down` it fetches the current tree from the daemon,
  parses it with the **existing** `parsujDrzewo` (`android/a11y-audit.ts`),
  converts `(x,y)` to pixels, picks the smallest `Wezel` containing the point, and
  describes it with the **existing** `nazwaElementu`, in the order
  `resource-id → text → content-desc → class → coordinates`. The query is
  **asynchronous and does not block** the control path: the raw event is written
  immediately, the name is attached to it by id; if the dump is late or fails,
  only "touch (x, y)" remains.
- **Effect:** "tapped **Zaloguj** (`app:id/login`)". Session Explorer-class
  results, without installing anything.
- **Reversibility:** the toggle stops uploading and launching the daemon; removal
  = deleting `packages/uidump/`, `vendor/mdf-uidump.jar`, and `dump-client.ts`.
  Phase 1 keeps working without names.

#### A conflict to resolve up front

Only **one** `UiAutomation` connection can exist at a time, and the
`uiautomator dump` used by the accessibility audit (`api.ts` → `/a11y-audit`,
`/accessibility/dump`) opens its own. When the daemon is running:

- the audit must **go through the daemon** (fetch the tree from it) rather than
  run its own `uiautomator dump` — otherwise the two connections clash;
- the daemon sets `FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES` so as not to disable
  TalkBack — the manual part of the farm's accessibility audit relies on it.

This is the only real coupling of the new module to an existing feature; it has to
be designed before the daemon ships.

### Phase 3 — screen transitions and FLAG_SECURE

- A stream of WindowManager events from logcat, event-driven, not polled:
  `adb logcat -b events -s wm_resume_activity:I wm_set_resumed_activity:I wm_task_to_front:I`
  → an entry "transition to screen X". In single-Activity/Compose apps the
  Activity name adds nothing — there, the frame diff from the stream buffer does.
- Detecting a black frame (`FLAG_SECURE`) → a `secure_screen` marker instead of an
  incorrect element name.
- **Reversibility:** a separate logcat process and a separate detector; they turn
  off independently of the rest.

### Phase 4 — readable playback

- A timeline with a thumbnail of the frame before each action (from the stream buffer).
- A "tapped here" overlay drawn on a canvas in the browser — we have exact
  coordinates, and `show_touches` will not show our touches anyway.
- Log export.

## Entry format

One NDJSON line per entry, gzip — like logcat. The element name is an **add-on**
appended as a separate line with the same `id`, so the raw trace is never lost
when a dump is late or fails:

```json
{"id": 1, "ts": 1725800000123, "typ": "touch", "akcja": "down", "x": 0.42, "y": 0.78}
{"id": 1, "ts": 1725800000123, "element": {"resourceId": "com.app:id/login", "tekst": "Zaloguj", "klasa": "Button", "nazwa": "Button (login)"}}
{"id": 2, "ts": 1725800002456, "typ": "text", "tekst": "janek@example.com"}
{"id": 3, "ts": 1725800003100, "typ": "text", "ukryte": true}
```

A `text` entry with `ukryte: true` and no `tekst` is redacted typing into a
password field (or into a field not confirmed as ordinary). The reader joins lines
by `id`: an action plus (optionally) its name. The `element` line is sometimes
absent (a touch on the background, Compose/Flutter/games/WebView, a late dump) —
then only the action and coordinates remain. This is expected, not a bug. Screen
transitions (`typ: "screen"`) are added by phase 3.

## Risks and things to confirm on hardware

- **Daemon latency.** The whole value of the variant rests on the daemon's dump
  being fast. Measure it on the target phones; if it still cannot keep up with
  fast tapping, some actions are left without a name — acceptable, but you need to
  see this on a live, animated screen, not a static one.
- **Detectability.** A persistent `UiAutomation` is lighter than `uiautomator dump`
  per action, but it still costs and is theoretically noticeable. Narrow the event
  types the daemon listens for.
- **Privacy.** The log carries typed text. Visibility (owner / administrator) and
  retention come from the artifacts mechanism; being off by default and a
  deliberate opt-in are part of that — the tester should know the session is being
  recorded.
- **Compose/Flutter/games** — names will be poor or absent; that is a limit of
  approach A, not a defect. If it turns out to be blocking, only then approach B
  (an accessibility service) from [session-recording.md](session-recording.md).
