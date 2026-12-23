# Session action log

**English** · [Polski](../pl/session-recording.md)

A record of what a human did on the phone during a session: what they tapped,
what they typed, where they scrolled, which screen they moved to — and showing
it later in a readable form. This is not implemented; this document describes
the path worth taking, and the limits we will run into anyway.

## A starting point that does not exist on an ordinary phone

On the farm **the image is driven by a browser, not by a finger on glass**. Every
tap, key, text and scroll goes over a WebSocket to the provider and passes
through one place:

- `packages/provider/src/worker.ts` → `handleInput(msg)` — the `touch`,
  `key`, `text`, `scroll` branches. There is even a `hadInput = true` there: the
  same place already knows today that the user did something.
- Coordinates arrive normalized 0..1 (`web/.../ScreenViewer.tsx`), the physical
  keyboard comes in through `DeviceControl.tsx` as `keyevent` or `inputText`.

This means that **we have the truth about the action — the gesture, the
coordinates, the typed text, the time — without guessing**. That inverts the
whole problem: on someone else's device this information has to be laboriously
reconstructed, whereas we send it ourselves.

Two routes that are obvious on an ordinary phone **do not work** for us — worth
writing down so nobody discovers them a second time:

- **`adb shell getevent` will see nothing.** It only sees events from the kernel
  (physical touch, uinput, UHID). Taps injected through scrcpy come in through
  `InputManager.injectInputEvent` with `deviceId=-1` and never reach
  `/dev/input`. The scrcpy man page says so outright: "*--show-touches … only shows
  physical touches (not clicks from scrcpy)*". For the same reason the developer
  overlay `show_touches` will not draw our taps
  (`pointer_location` will — it is drawn lower, in the InputDispatcher).
- **`dumpsys input` won't either.** It keeps the last 10 events, and on a
  `user` build each is redacted down to the bare string `"MotionEvent"`.

## What has to be built

A plain `(x, y)` is not yet "they tapped **Log in**". Two things are missing:
naming the element under the coordinate and detecting the transition between
screens.

## Approach A — without installing anything (chosen for now)

We take the element name from a UI tree dump, the same as the accessibility
audit. The farm **can already do this today**:

- tree dump: `provider/src/api.ts`, route `/devices/:serial/accessibility/dump`
  (`uiautomator dump … ; cat …`),
- parser: `provider/src/android/a11y-audit.ts` → `parseTree(xml)` returns a list
  of `Node` with `rect {x1,y1,x2,y2}` in pixels, `id` (resource-id), `text`,
  `description` (content-desc), `class`, `password`,
- a human name: `elementName(n)` in the same file.

Hitting an element: convert normalized `(x, y)` to pixels, pick the
**smallest node whose `rect` contains the point**, and describe it in the order
`resource-id → text → content-desc → class → coordinates alone`. That order is
not made up: Google (Robo) and Maestro arrived at it independently.

The typed text **we know directly** — we are the ones who sent it through
`inputText`/`text`. There is no need to read it from anywhere, so password
redaction (see below) does not concern us at this point.

### Element fields in the log

The enrichment line (`{ time, id, ts, element: {…} }`, English keys) carries as
much context as the tree can give — so that from the log you can see *what* was
tapped, not just *where*:

| Key | Android | iOS | Meaning |
|-------|:---:|:---:|-----------|
| `name` | ✓ | ✓ | Human name ("Button (login)"; on iOS the label/name). |
| `resourceId` | ✓ | — | `resource-id` (Android). |
| `text` | ✓ | ✓ | The element's text/`value` (never for a password field). |
| `description` | ✓ | — | `content-desc`. |
| `class` | ✓ | ✓ | Class / XCUIElement type (without the prefix). |
| `package` | ✓ | — | The app package — in which app/screen the tap landed. |
| `hint` | ✓ | — | A field hint — what it is for, even when empty. |
| `enabled` | ✓ | ✓ | Written **only when `false`** — a trace of a tap on a dead control. |
| `bounds` | ✓ | ✓ | The element's rectangle `{x,y,w,h}` normalized 0..1 (like the action coordinates). |
| `password` | ✓ | ✓ | A password field — text redacted. |
| `textField` | ✓ | ✓ | An input field. |

Android takes this from `uiautomator dump` (a rich tree), iOS from WDA `/source` —
hence `package`, `hint` and `description` only on the Android side: WDA does not
report them per node. Absent fields drop out of the entry (no `null`s), so the
log stays readable.

Transition between screens without installation: the WindowManager event stream
from logcat, driven by events, not by polling:

```
adb logcat -b events -s wm_resume_activity:I wm_set_resumed_activity:I wm_task_to_front:I
```

Gives the Activity name on every screen change. In single-Activity apps and in
Compose the name says little — there the transition has to be detected by a frame
difference.

### Limits of approach A to know up front

- **The dump is slow: 1–5 s.** `uiautomator dump` waits for a second of event
  silence (`waitForIdle`) and starts `app_process`. On an animated screen it
  returns `ERROR: could not get idle state`. **It cannot be called in a loop
  per tap.** Two answers, in order of rising cost:
  1. to start — a dump after the gesture, with brief buffering; we accept that on
     fast tapping some actions will get only coordinates;
  2. eventually — **one persistent `UiAutomation` connection** in the
     `app_process` process alongside scrcpy-server (this is how atx-agent and the
     Appium server work); the dump drops to ~100–300 ms. That is still the
     accessibility tree, but **without installing a service** — which is why it
     fits within approach A.
- **The screen before the tap.** 200 ms after the tap the screen has often
  already switched; naming the element needs the state *before* the action. We
  have the H.264 stream — buffer frames and take the one at `t − ~100 ms`.
- **Fidelity depends on the app.** Native Android with `resource-id` — very
  good. **Compose** — resource-id usually absent (present only with `testTag` +
  `testTagsAsResourceId`), text/description/bounds remain. **Flutter, games,
  canvas** — the tree is empty or vestigial, practically only coordinates.
  **WebView** — text is present, resource-id is not.
- **Icons without a label.** More than half of the clickable icons in apps have
  no description at all — the tree will not fix that (neither will an
  accessibility service). For such hits what remains is `resource-id` or
  coordinates; a name from the image (OCR/icon classifier) is a separate, later
  step.

## Approach B — accessibility service (for later, if A is not enough)

We install a small APK with an `AccessibilityService`. The farm already has a
pattern for such an APK: `packages/agent/` (four classes, build without Gradle,
permission granted through `pm grant … WRITE_SECURE_SETTINGS`). Enabling it
**purely through adb, without a consent dialog on the phone**:

```
adb install -r service.apk
adb shell settings put secure enabled_accessibility_services pkg/pkg.MyService
adb shell settings put secure accessibility_enabled 1
```

Writing directly to `Settings.Secure` bypasses the consent dialog and the
"Restricted setting" block from Android 13 (which only applies to the UI toggle
for sideloaded apps; `adb install` is session-based, hence exempt). It survives a
restart on most OEMs.

What `onAccessibilityEvent` gives — that is, exactly "what, where, what text":

- `TYPE_VIEW_CLICKED` / `TYPE_VIEW_LONG_CLICKED` — the element with `resource-id`,
  text, content-desc, bounds (with `canRetrieveWindowContent` +
  `flagReportViewIds`),
- `TYPE_VIEW_TEXT_CHANGED` — the full text of the field plus `beforeText`/change
  indices, i.e. the characters actually typed (redundant for us anyway — we know
  the text),
- `TYPE_VIEW_SCROLLED` — scrolls,
- `TYPE_WINDOW_STATE_CHANGED` — a screen change with the Activity name, more
  precise than the logcat from approach A.

Why **B is still for later**:

- **Apps with RASP will detect the service and refuse to run.** The same
  mechanism is used by overlay trojans, so sensitive apps check
  `enabled_accessibility_services` against an allowlist and block. The service
  cannot be hidden without root.
- **Android 14+** lets an app mark fields as `accessibilityDataSensitive` —
  then an ordinary service (not `isAccessibilityTool`) cannot see them. In
  practice few use it, but it is a risk.
- Add to that maintaining the APK and the service lifecycle on every device.

The intermediate variant `adb shell uiautomator events` (an event stream from the
shell, without installation) is out: no node details, and its behavior on
Android 10+ is uncertain and undocumented.

## A trap shared by A and B: FLAG_SECURE

Since Android 12 scrcpy stands up an unsafe virtual display, so screens with
`FLAG_SECURE` (login, payment screens) **are black in the preview** — there
neither a frame nor OCR gives anything. An accessibility service does see
`FLAG_SECURE` (it is not protection against a11y), but in approach A we have no
way to name an element from a black frame. In practice: detect black frames and
record a `secure_screen` marker instead of a wrong label. On Android 15+ on a
`debuggable` build this is removed by `settings put secure disable_secure_windows 1`.

## Where to plug this into the farm

The pattern is ready — logcat goes through exactly this path:

1. **Capture** — logging in `worker.ts:handleInput`, enriched with the element
   name from the hit against the tree (approach A). The gesture, coordinates and
   text are right there.
2. **Lifecycle** — start on device takeover, end on release, like
   `startLogcatCapture` / `finishLogcatCapture` in
   `server/src/routes/devices.ts` (the `/:serial/control` routes).
3. **Storage** — a new `kind` in `session_artifacts` (the schema says so
   outright: "*video will come the same way*", `server/src/db/schema.ts`). The
   file stays on the provider, the server keeps a pointer — like in
   `services/artifact.service.ts`. The entry format is worth modeling on Robo:
   `eventType` + `elementDescriptors` ordered from the target to the ancestors.
4. **Action preview** — draw the "tapped here" overlay on the browser side on a
   canvas; we have the exact coordinates, and `show_touches` will not show our
   taps anyway.
