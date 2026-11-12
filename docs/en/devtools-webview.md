# DevTools — WebView inspection (Android)

The **DevTools** tab on the Android phone control screen lets you inspect
**WebView** content just like in Chrome DevTools — without leaving the farm and
without any setup on the developer's side. It's the **web** layer (HTML DOM, CSS,
console, storage), not native views — those are under uiautomator (the
"Accessibility" tab and audit).

## Requirements

It works only for a **debuggable WebView**:

- an app built with `WebView.setWebContentsDebuggingEnabled(true)` (debug builds
  usually have it enabled), or
- Chrome / any page open in Chrome on the phone.

When the foreground app doesn't expose a debuggable WebView, the tab shows
**"No debuggable WebView"**. Once you reach a screen with a WebView, it is
**detected automatically** (or click "Reconnect").

## Panels

### DOM tree
The tree of the entire page (limit ~4000 nodes).

- **Filter** by `tag` / `#id` / `.class` / text — shows matches together with
  their ancestors.
- **Copy** — the whole tree as indented text.
- Clicking a node → highlights the element in the preview and opens it in the
  "Element" panel.

### Element
Details of the selected element: breadcrumb, `tag #id .class`, **Text**,
**Styles**, **Computed**, the **box model**, **Attributes**, and **Accessibility** —
the computed **role** and **name**, i.e. what the screen reader announces (gaps
are often visible right away: a button with no accessible name).

### Console
- **Log stream**: `console.*`, uncaught exceptions, and browser entries —
  captured **from the moment of connection** (older ones appear after you refresh the page).
- **REPL**: type a JS expression and Enter — it runs in the page and shows the result.
- "Clear" clears the list.

### Storage
`localStorage`, `sessionStorage`, and the current page's **cookies**. "Clear storage"
wipes all three at once — a handy **WebView reset between tests**.

## Selecting vs controlling

The **Selecting / Controlling** toggle above the preview:

- **Selecting** — a click on the preview picks the element under the cursor.
- **Controlling** — tap/swipe drive the phone as usual (to navigate to the
  screen with the WebView). When no WebView is detected, taps control the phone anyway.

## How it works

The provider connects to the WebView via the **Chrome DevTools Protocol**:
`adb forward tcp:<port> localabstract:<…_devtools_remote>` → a `page`-type target →
a single WS connection. The element under a point is read with
`document.elementFromPoint` (`Runtime.evaluate`), accessibility —
`Accessibility.getPartialAXTree`, logs — the `Runtime.consoleAPICalled` /
`Runtime.exceptionThrown` / `Log.entryAdded` events, storage — `Storage.getCookies`
+ `evaluate`. The browser doesn't know CDP — the provider exposes plain HTTP
(`/inspect/*`), and the web polls.

The WebView's bounds on screen (for mapping clicks to page coordinates) come from
the UI tree (uiautomator); when it's empty (**Compose**/banking apps) — we estimate
them from the CDP viewport and the system bar insets. Hence the "WebView area
estimated" badge and a possible slight hit offset.

## Limitations and when to use adb

- We capture from the moment of connection (page startup logs — after a refresh).
- Works per foreground WebView; on Compose apps the bounds are sometimes estimated.
- **For heavy debugging** (breakpoints, the Sources panel, full Network with
  timing) use **`chrome://inspect`** over the remote‑ADB bridge — you then get the
  full, native Chrome DevTools on your own machine. See
  [zdalny-debug-android.md](zdalny-debug-android.md).
