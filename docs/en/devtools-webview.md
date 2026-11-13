# DevTools - WebView inspection (Android)

**English** · [Polski](../pl/devtools-webview.md)

The **DevTools** tab on the Android phone control screen lets you inspect
**WebView** content just like in Chrome DevTools - without leaving the farm and
without any setup on the developer's side. It's the **web** layer (HTML DOM, CSS,
console, storage), not native views - those are under uiautomator (the
"Accessibility" tab and audit).

For full debugging (Network, Sources, breakpoints) there's the **"Full
DevTools"** button - it opens the real Chrome DevTools for the page in a new tab,
see [Full Chrome DevTools](#full-chrome-devtools).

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
A simplified tree of the entire page (limit ~4000 nodes): **elements** only, with
`#id` and classes. It has no text nodes (text only on leaves), comments, **Shadow
DOM**, **iframe** contents or pseudo-elements - and it's a snapshot (↻ refreshes).
That's why it differs from Chrome DevTools' Elements panel; the full, live tree is
in [Full Chrome DevTools](#full-chrome-devtools).

- **Filter** by `tag` / `#id` / `.class` / text - shows matches together with
  their ancestors.
- **Copy** - the whole tree as indented text.
- Clicking a node → highlights the element in the preview and opens it in the
  "Element" panel.

### Element
Details of the selected element: breadcrumb, `tag #id .class`, **Text**,
**Styles**, **Computed**, the **box model**, **Attributes**, and **Accessibility** -
the computed **role** and **name**, i.e. what the screen reader announces (gaps
are often visible right away: a button with no accessible name).

### Console
- **Log stream**: `console.*`, uncaught exceptions, and browser entries -
  captured **from the moment of connection** (older ones appear after you refresh the page).
- **REPL**: type a JS expression and Enter - it runs in the page and shows the result.
- "Clear" clears the list.

### Storage
`localStorage`, `sessionStorage`, and the current page's **cookies**. "Clear storage"
wipes all three at once - a handy **WebView reset between tests**.

## Full Chrome DevTools

The **"↗ Full DevTools"** button (in the tab's status row) opens the **real Chrome
DevTools** for the WebView's page in a new tab: Elements with the full, live tree,
Console, **Network**, **Sources** with breakpoints, Application, Performance - with
a preview of the phone's screen. No adb or cable on the user's side, one click,
also on a farm **without HTTPS**.

- **"⧉ DevTools link"** copies the same address - open it in any tab or send it to
  someone. The link is **one-time and valid for 60 s**; every click on either button
  issues a new one and invalidates the previous.
- **One client at a time.** A WebView accepts one DevTools connection, so full
  DevTools **takes it over** from the MDF inspector - the tab then shows "Full
  DevTools is connected to this page" and a "Disconnect DevTools" button. After the
  DevTools tab is closed, the inspector **comes back by itself** (within ~35 s: 30 s
  for a possible DevTools reconnect + the retry cycle).
- **Several phones** - each has its own port and its own connection; a second
  DevTools window on the same phone takes the connection over from the first.
- **Who can:** only the person holding the session on the phone (DevTools runs
  arbitrary JS in the page) - no exception for admins. Ending the session closes
  DevTools.
- **Internet on the provider** is needed the first time a given WebView version is
  opened (the frontend is fetched and kept in memory, see below) - **unless the
  frontend is on disk**: the offline bundle (`ops/bundle.sh`) includes it, and you
  add one by hand with `node ops/fetch-devtools-frontend.mjs <revision>
  packages/provider/vendor/devtools-frontend`. Without internet the provider takes
  that exact version from disk, or else the newest one available (a newer frontend
  drives older WebViews fine). `DEVTOOLS_FRONTEND_OFFLINE=1` in `.env` stops it
  trying Google at all.

## Selecting vs controlling

The **Selecting / Controlling** toggle above the preview:

- **Selecting** - a click on the preview picks the element under the cursor.
- **Controlling** - tap/swipe drive the phone as usual (to navigate to the
  screen with the WebView). When no WebView is detected, taps control the phone anyway.

## How it works

The provider connects to the WebView via the **Chrome DevTools Protocol**:
`adb forward tcp:<port> localabstract:<…_devtools_remote>` → a `page`-type target →
a single WS connection. The element under a point is read with
`document.elementFromPoint` (`Runtime.evaluate`), accessibility -
`Accessibility.getPartialAXTree`, logs - the `Runtime.consoleAPICalled` /
`Runtime.exceptionThrown` / `Log.entryAdded` events, storage - `Storage.getCookies`
+ `evaluate`. The browser doesn't know CDP - the provider exposes plain HTTP
(`/inspect/*`), and the web polls.

**Full DevTools** takes the same route, but without translation: the provider serves
the Chrome DevTools frontend from the **phone's stream port**
(`/devtools-ui/@<revision>/`, files from `chrome-devtools-frontend.appspot.com` for
the exact Chromium version of that WebView, kept in memory) and on the same port
passes CDP through unchanged (`/devtools/<ticket>`, a separate one-time ticket from
the server). The same origin is required: the frontend's CSP admits WebSockets only
to `'self'` and `127.0.0.1`, so Google's page opened directly can't reach the farm.
Without TLS the page isn't a "secure context" and lacks `crypto.randomUUID` - the
provider adds a small polyfill. The `devtools://…` link (Chrome's built-in DevTools)
is only a last resort: it connects to localhost only, so it works just on the farm
machine itself.

The WebView's bounds on screen (for mapping clicks to page coordinates) come from
the UI tree (uiautomator); when it's empty (**Compose**/hardened apps) - we estimate
them from the CDP viewport and the system bar insets. Hence the "WebView area
estimated" badge and a possible slight hit offset.

## Limitations and when to use adb

- We capture from the moment of connection (page startup logs - after a refresh).
- Works per foreground WebView; on Compose apps the bounds are sometimes estimated.
- **For heavy debugging** (breakpoints, the Sources panel, full Network with
  timing) use the **"Full DevTools"** button. The alternative without the farm in
  between: **`chrome://inspect`** over the remote-ADB bridge (needs a local `adb`),
  see [zdalny-debug-android.md](android-remote-debug.md).
