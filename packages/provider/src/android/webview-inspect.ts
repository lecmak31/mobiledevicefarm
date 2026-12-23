import net from 'node:net';
import { adb, isSafeSocketName } from './adb-args.js';
import { execSync } from 'node:child_process';
import WebSocket from 'ws';
import pino from 'pino';
import { executeShell } from './shell.js';
import { lazyDumpCommand, readUiTree } from './ui-tree.js';
import {
  startDaemon,
  stopDaemon,
  isDaemonRunning,
  daemonDumpTree,
  daemonOwned,
  daemonKept,
} from '../recording/dump-daemon.js';
import type { DeviceTracker } from '../tracker.js';

const logger = pino({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  transport:
    process.env.NODE_ENV !== 'production'
      ? { target: 'pino-pretty', options: { colorize: true } }
      : undefined,
});

/**
 * WebView inspector (Android, Chrome DevTools Protocol).
 *
 * A debuggable WebView/Chrome on the phone exposes an abstract unix socket
 * (`@webview_devtools_remote_<pid>` / `@chrome_devtools_remote`). We bridge it to
 * a host TCP port with `adb forward … localabstract:`, speak CDP to the page
 * target, and pick the element under a point with one `Runtime.evaluate`
 * (`document.elementFromPoint`) — the whole DevTools "inspect" read in a single
 * round-trip, done IN the page so scroll and devicePixelRatio already agree.
 *
 * The browser never sees CDP: it sends a screen fraction (0..1, the same
 * convention as touch) and gets back the node plus a highlight rect, also as
 * fractions, ready to draw over the scrcpy canvas.
 */

export class NoWebviewError extends Error {
  readonly code = 'no_webview';
  constructor() {
    super('No debuggable WebView/Chrome found on this device');
    this.name = 'NoWebviewError';
  }
}

export class DevtoolsOpenError extends Error {
  readonly code = 'devtools_open';
  constructor() {
    super('Full DevTools is attached to this WebView — close it to use the inspector');
    this.name = 'DevtoolsOpenError';
  }
}

export class InspectNotEnabledError extends Error {
  readonly code = 'inspect_not_enabled';
  constructor() {
    super('WebView inspector is not enabled for this device');
    this.name = 'InspectNotEnabledError';
  }
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * How the WebView's on-screen rectangle was found:
 *  - 'uiautomator': exact node bounds from the UI tree (pixel-accurate),
 *  - 'cdp': estimated from the page's viewport size + system-bar insets,
 *  - 'fullscreen': nothing worked, the whole display is assumed (least accurate).
 */
export type BoundsSource = 'uiautomator' | 'cdp' | 'fullscreen';

/** One Console-panel line: a console.* call, an uncaught exception or a log entry. */
interface ConsoleEntry {
  level: string;
  text: string;
  time: number;
  url?: string;
}

interface InspectSession {
  serial: string;
  /** adb-forwarded host TCP port → device localabstract socket. */
  port: number;
  socket: string;
  pkg: string;
  ws: WebSocket;
  target: { title: string; url: string };
  /** WebView rectangle on the device screen (physical px); null = assume fullscreen. */
  wv: Rect | null;
  /** How `wv` was obtained — drives the accuracy hint in the UI. */
  boundsSource: BoundsSource;
  /** Physical screen px — scrcpy/touch/uiautomator coordinate space. */
  physW: number;
  physH: number;
  dpr: number;
  openedAt: number;
  nextId: number;
  pending: Map<number, { resolve: (v: any) => void; reject: (e: any) => void; timer: NodeJS.Timeout }>;
  /** Ring buffer of console/exception/log entries for the Console panel. */
  console: ConsoleEntry[];
}

const sessions = new Map<string, InspectSession>();

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

/** The foreground app's package — the WebView we want is almost always its own. */
async function foregroundPackage(tracker: DeviceTracker, serial: string): Promise<string | null> {
  const extract = (s: string): string | null => {
    const m = s.match(/\bu\d+\s+([A-Za-z][A-Za-z0-9_.]+)\//);
    return m ? m[1] : null;
  };
  try {
    const a = await executeShell(tracker, serial, 'dumpsys activity activities | grep mResumedActivity');
    const p = extract(a);
    if (p) return p;
  } catch {
    /* fall through to focused window */
  }
  try {
    return extract(await executeShell(tracker, serial, 'dumpsys window | grep mCurrentFocus'));
  } catch {
    return null;
  }
}

/** Effective display size in px (the space scrcpy/touch/uiautomator use). */
async function screenSize(tracker: DeviceTracker, serial: string): Promise<{ w: number; h: number }> {
  const out = await executeShell(tracker, serial, 'wm size');
  // "Physical size: 1080x2340" and optionally "Override size: 720x1560" — the
  // override, when set, is what input and the UI tree are scaled to.
  const all = [...out.matchAll(/size:\s*(\d+)x(\d+)/g)];
  const last = all[all.length - 1];
  if (!last) return { w: 1080, h: 1920 };
  return { w: Number(last[1]), h: Number(last[2]) };
}

/**
 * Debuggable devtools sockets on the device, with the owning package.
 *
 * `/proc/net/unix` lists abstract sockets with a leading `@`. WebView names carry
 * the host pid (`webview_devtools_remote_<pid>`), Chrome a fixed name, Stetho the
 * package. We resolve the pid ones to a package via `ps` so we can match the
 * foreground app.
 */
async function listDevtoolsSockets(
  tracker: DeviceTracker,
  serial: string
): Promise<{ socket: string; pkg: string | null }[]> {
  const unix = await executeShell(tracker, serial, 'cat /proc/net/unix');
  const names = new Set<string>();
  for (const line of unix.split('\n')) {
    const tok = line.trim().split(/\s+/).pop() ?? '';
    // The name comes from an app on the phone — keep only plain names; it later
    // reaches an adb argument and must not carry anything a shell would read.
    if (tok.startsWith('@') && tok.includes('devtools_remote') && isSafeSocketName(tok.slice(1))) names.add(tok.slice(1));
  }
  if (names.size === 0) return [];

  // pid → package, for the webview_devtools_remote_<pid> sockets.
  let psOut = '';
  try {
    psOut = await executeShell(tracker, serial, 'ps -A -o PID,NAME 2>/dev/null || ps');
  } catch {
    /* best effort */
  }
  const pidPkg = new Map<string, string>();
  for (const line of psOut.split('\n')) {
    const parts = line.trim().split(/\s+/);
    // "PID NAME" or legacy ps columns — take the first numeric and the last token.
    const pid = parts.find((p) => /^\d+$/.test(p));
    const name = parts[parts.length - 1];
    if (pid && name && name.includes('.')) pidPkg.set(pid, name);
  }

  const out: { socket: string; pkg: string | null }[] = [];
  for (const socket of names) {
    let pkg: string | null = null;
    const wv = socket.match(/^webview_devtools_remote_(\d+)$/);
    const stetho = socket.match(/^stetho_(.+)_devtools_remote$/);
    if (socket === 'chrome_devtools_remote') pkg = 'com.android.chrome';
    else if (wv) pkg = pidPkg.get(wv[1]) ?? null;
    else if (stetho) pkg = stetho[1];
    out.push({ socket, pkg });
  }
  return out;
}

/**
 * The UI tree XML, preferring the uidump daemon (UiAutomation `getWindows()`,
 * aimed at the foreground package) over a lazy `uiautomator dump`. On Compose /
 * hardware-accelerated apps the lazy dump often returns an EMPTY tree, where the
 * daemon still produces nodes — the same reason the accessibility audit uses it.
 * Returns '' when neither yields a tree (then the caller falls back to CDP).
 */
async function uiTreeXml(tracker: DeviceTracker, serial: string, pkg: string | null): Promise<string> {
  const wasBefore = daemonOwned(serial);
  const hasDaemon = await startDaemon(serial).catch(() => false);
  try {
    return await readUiTree(
      {
        daemonRunning: () => isDaemonRunning(serial),
        daemonDump: (target) => daemonDumpTree(serial, target),
        lazyDump: () => executeShell(tracker, serial, lazyDumpCommand('/data/local/tmp/mdf-inspect.xml')),
      },
      pkg
    );
  } catch {
    return '';
  } finally {
    // Leave a daemon that was already up (recording / action log); stop only ours.
    if (!wasBefore && hasDaemon && !daemonKept(serial)) stopDaemon(serial);
  }
}

/** Largest `*WebView` node rectangle (physical px) in the tree; null if none. */
function parseWebviewBounds(xml: string): Rect | null {
  if (!xml) return null;
  // Any class ending in `WebView` (standard `android.webkit.WebView` or a custom
  // subclass). `bounds` always follows `class` in a uiautomator node. Largest
  // wins, for nested/overlapping WebViews.
  const re = /class="[^"]*WebView"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g;
  let best: Rect | null = null;
  let bestArea = 0;
  for (const m of xml.matchAll(re)) {
    const r = { left: +m[1], top: +m[2], right: +m[3], bottom: +m[4] };
    const area = (r.right - r.left) * (r.bottom - r.top);
    if (area > bestArea) {
      bestArea = area;
      best = r;
    }
  }
  return best;
}

/**
 * Status-bar (top) and navigation-bar (bottom) inset heights in px, from
 * `dumpsys window`. Used to place the WebView rectangle when the UI tree gives no
 * bounds: the web content fills the screen minus these bars.
 */
async function systemBars(tracker: DeviceTracker, serial: string): Promise<{ status: number; nav: number }> {
  try {
    const out = await executeShell(
      tracker,
      serial,
      "dumpsys window windows | grep -E 'type=statusBars|type=navigationBars' | head -4"
    );
    const s = out.match(/type=statusBars[^}]*?\btop=(\d+)/);
    const n = out.match(/type=navigationBars[^}]*?\bbottom=(\d+)/);
    return { status: s ? +s[1] : 0, nav: n ? +n[1] : 0 };
  } catch {
    return { status: 0, nav: 0 };
  }
}

function cdpCall(session: InspectSession, method: string, params: Record<string, unknown> = {}): Promise<any> {
  const id = session.nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      session.pending.delete(id);
      reject(new Error(`CDP ${method} timed out`));
    }, 5000);
    session.pending.set(id, { resolve, reject, timer });
    session.ws.send(JSON.stringify({ id, method, params }));
  });
}

/** Runtime.evaluate returning a JSON string the page built; parsed here. */
async function cdpEvalJson(session: InspectSession, expression: string): Promise<any> {
  const res = await cdpCall(session, 'Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: false,
  });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description ?? 'evaluate failed');
  }
  const value = res.result?.value;
  if (typeof value !== 'string') return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** Locator expression: topmost element at a CSS point. */
function pickLocate(cssX: number, cssY: number): string {
  return 'document.elementFromPoint(' + cssX + ',' + cssY + ')';
}

/** Locator expression: element reached by walking child indices from the root. */
function pathLocate(path: number[]): string {
  return '(function(){var el=document.documentElement;var p=' + JSON.stringify(path) + ';for(var i=0;i<p.length;i++){if(!el)break;el=el.children[p[i]];}return el;})()';
}

/**
 * The in-page reader, as a function run ON the located element (`this`) via
 * `Runtime.callFunctionOn`. Returns everything the panel shows — including the
 * element's text and form value — plus its `path` (child indices from the root)
 * so the UI can sync the DOM tree with a picked node.
 */
const DETAIL_FN = `function(){
  var el = this;
  var base = { dpr: window.devicePixelRatio || 1, iw: window.innerWidth, ih: window.innerHeight };
  if (!el || el.nodeType !== 1) return JSON.stringify(Object.assign({ found: false }, base));
  function sel(e){
    var s = e.tagName.toLowerCase();
    if (e.id) s += '#' + e.id;
    if (e.classList && e.classList.length) s += '.' + Array.prototype.slice.call(e.classList, 0, 3).join('.');
    return s;
  }
  function pathOf(n){ var p=[]; while(n && n.parentElement){ p.unshift(Array.prototype.indexOf.call(n.parentElement.children, n)); n = n.parentElement; } return p; }
  var crumb = [], p = el, depth = 0;
  while (p && p.nodeType === 1 && depth < 8){ crumb.unshift(sel(p)); p = p.parentElement; depth++; }
  var cs = window.getComputedStyle(el);
  var want = ['display','position','color','background-color','font-size','font-weight','line-height','padding','margin','border','width','height','z-index','opacity'];
  var computed = {};
  want.forEach(function(k){ computed[k] = cs.getPropertyValue(k); });
  var attrs = {};
  for (var i = 0; i < el.attributes.length; i++){ attrs[el.attributes[i].name] = el.attributes[i].value; }
  var num = function(v){ return parseFloat(v) || 0; };
  var box = {
    mt: num(cs.marginTop), mr: num(cs.marginRight), mb: num(cs.marginBottom), ml: num(cs.marginLeft),
    pt: num(cs.paddingTop), pr: num(cs.paddingRight), pb: num(cs.paddingBottom), pl: num(cs.paddingLeft),
    bt: num(cs.borderTopWidth), br: num(cs.borderRightWidth), bb: num(cs.borderBottomWidth), bl: num(cs.borderLeftWidth)
  };
  var r = el.getBoundingClientRect();
  var outer = el.outerHTML || '';
  if (outer.length > 500) outer = outer.slice(0, 500) + '\\u2026';
  var text = '';
  // innerText (visible text, excludes <style>/<script> and hidden nodes) is far
  // more useful than textContent for a label; SVG etc. has no innerText → fall back.
  try { text = (typeof el.innerText === 'string' ? el.innerText : (el.textContent || '')).trim().replace(/\\s+/g, ' '); } catch (e) {}
  if (text.length > 300) text = text.slice(0, 300) + '\\u2026';
  var value = null;
  try { if ('value' in el && typeof el.value === 'string') value = el.value; } catch (e) {}
  return JSON.stringify(Object.assign({
    found: true, path: pathOf(el), tag: el.tagName.toLowerCase(), id: el.id || null,
    classes: Array.prototype.slice.call(el.classList || []),
    attrs: attrs, computed: computed, crumb: crumb, outer: outer, box: box,
    rect: { x: r.x, y: r.y, w: r.width, h: r.height },
    text: text, value: value
  }, base));
}`;

/** Flatten an Accessibility.getPartialAXTree result to role / name / value / props. */
function parseAx(axRes: any): any {
  const nodes = axRes?.nodes ?? [];
  const n = nodes.find((x: any) => !x.ignored) ?? nodes[0];
  if (!n) return null;
  const properties: Record<string, unknown> = {};
  for (const p of n.properties ?? []) {
    const val = p?.value?.value;
    if (val !== undefined) properties[p.name] = val;
  }
  return {
    role: n.role?.value ?? null,
    name: n.name?.value ?? null,
    value: n.value?.value ?? null,
    ignored: !!n.ignored,
    properties,
  };
}

/**
 * Resolve an element (by a locator expression), then read its details and its
 * accessibility node. We evaluate to an object handle (not by value), run the
 * detail reader on it, and query the AX tree by the same handle — then release
 * it. Returns null when the locator matched no element.
 */
async function readElement(session: InspectSession, locate: string): Promise<{ detail: any; ax: any } | null> {
  const loc = await cdpCall(session, 'Runtime.evaluate', { expression: locate, returnByValue: false });
  const objectId = loc?.result?.objectId;
  if (!objectId) return null;
  try {
    const det = await cdpCall(session, 'Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: DETAIL_FN,
      returnByValue: true,
    });
    let detail: any = null;
    const v = det?.result?.value;
    if (typeof v === 'string') {
      try {
        detail = JSON.parse(v);
      } catch {
        /* leave null */
      }
    }
    let ax: any = null;
    try {
      ax = parseAx(await cdpCall(session, 'Accessibility.getPartialAXTree', { objectId, fetchRelatives: false }));
    } catch {
      // Accessibility data is optional — the rest of the panel still works.
    }
    return { detail, ax };
  } finally {
    cdpCall(session, 'Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

/**
 * Serialize the whole element tree (tag / id / classes / short text + `path`),
 * capped at `max` nodes so a huge SPA can't blow up the payload. A subtree cut by
 * the cap is flagged with `more` (its real child count) so the UI can show it was
 * truncated.
 */
function treeExpression(max: number): string {
  return `(function(){
    var MAX=${max}, count=0, truncated=false;
    function ser(el, path){
      if(count>=MAX){ truncated=true; return null; }
      count++;
      var node={ tag: el.tagName.toLowerCase(), id: el.id||null,
        cls: el.classList ? Array.prototype.slice.call(el.classList, 0, 4) : [], path: path };
      var kids=el.children;
      if(kids.length===0){ var tx=(el.textContent||'').trim().replace(/\\s+/g,' '); if(tx) node.text = tx.length>40 ? tx.slice(0,40)+'\\u2026' : tx; }
      var ch=[];
      for(var i=0;i<kids.length;i++){ var c=ser(kids[i], path.concat(i)); if(c) ch.push(c); }
      if(ch.length) node.children=ch; else if(kids.length) node.more=kids.length;
      return node;
    }
    var root=ser(document.documentElement, []);
    return JSON.stringify({ tree: root, truncated: truncated, count: count });
  })()`;
}

/** A console/eval RemoteObject → a short display string. */
function previewArg(a: any): string {
  if (!a) return '';
  if (a.type === 'string') return a.value ?? '';
  if (a.value !== undefined) return typeof a.value === 'object' ? JSON.stringify(a.value) : String(a.value);
  if (a.unserializableValue) return String(a.unserializableValue);
  if (a.preview && Array.isArray(a.preview.properties)) {
    const props = a.preview.properties.map((p: any) => `${p.name}: ${p.value}`).join(', ');
    return `${a.preview.description ?? a.description ?? ''} {${props}${a.preview.overflow ? ', …' : ''}}`;
  }
  return a.description ?? a.className ?? a.type ?? '';
}

function pushConsole(session: InspectSession, level: string, text: string, url?: string): void {
  session.console.push({ level, text, time: Date.now(), url });
  if (session.console.length > 300) session.console.shift();
}

/** Buffer console API calls, uncaught exceptions and browser log entries. */
function onCdpEvent(session: InspectSession, msg: any): void {
  const p = msg.params ?? {};
  if (msg.method === 'Runtime.consoleAPICalled') {
    pushConsole(session, p.type ?? 'log', (p.args ?? []).map(previewArg).join(' '), p.stackTrace?.callFrames?.[0]?.url);
  } else if (msg.method === 'Runtime.exceptionThrown') {
    const d = p.exceptionDetails ?? {};
    pushConsole(session, 'error', d.exception?.description ?? d.text ?? 'Uncaught exception', d.url);
  } else if (msg.method === 'Log.entryAdded') {
    const e = p.entry ?? {};
    const lvl = e.level === 'warning' ? 'warn' : e.level === 'error' ? 'error' : 'info';
    pushConsole(session, lvl, e.text ?? '', e.url);
  }
}

async function openCdp(wsUrl: string, session: InspectSession): Promise<void> {
  const ws = new WebSocket(wsUrl, { perMessageDeflate: false });
  session.ws = ws;
  ws.on('message', (data: WebSocket.RawData) => {
    let msg: any;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg.id != null) {
      const p = session.pending.get(msg.id);
      if (p) {
        session.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message ?? 'CDP error'));
        else p.resolve(msg.result);
      }
    } else if (msg.method) {
      try {
        onCdpEvent(session, msg);
      } catch {
        /* ignore malformed events */
      }
    }
  });
  ws.on('close', () => {
    // The page navigated/closed — drop the session so the UI re-enables cleanly,
    // and its forward with it: the socket name carries the WebView's pid, so a
    // forward to a dead process is dead too and would only pile up.
    if (sessions.get(session.serial) === session) {
      sessions.delete(session.serial);
      removeForward(session.serial, session.port);
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (e) => reject(e));
  });
}

interface CdpTarget {
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
  devtoolsFrontendUrl?: string;
}

function removeForward(serial: string, port: number): void {
  try {
    execSync(`adb -s ${serial} forward --remove tcp:${port}`, { stdio: 'pipe' });
  } catch {
    /* already gone */
  }
}

/** Forwards on this device that point at a WebView/Chrome DevTools socket. */
export function parseDevtoolsForwards(list: string, serial: string): number[] {
  const ports: number[] = [];
  for (const line of list.split('\n')) {
    const m = /^(\S+)\s+tcp:(\d+)\s+localabstract:(\S*devtools_remote\S*)\s*$/.exec(line.trim());
    if (m && m[1] === serial) ports.push(Number(m[2]));
  }
  return ports;
}

/**
 * Remove DevTools forwards on the device that nothing here owns — left by a
 * provider restart (adb keeps forwards, the new process doesn't know them) or a
 * session that died without cleanup. The inspector session's and the DevTools
 * link's own ports are kept.
 */
export function sweepDevtoolsForwards(serial: string): void {
  const keep = new Set<number>();
  const s = sessions.get(serial);
  if (s) keep.add(s.port);
  const link = devtools.get(serial);
  if (link) keep.add(link.port);
  let list = '';
  try {
    list = execSync(`adb -s ${serial} forward --list`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  } catch {
    return;
  }
  for (const port of parseDevtoolsForwards(list, serial)) {
    if (!keep.has(port)) removeForward(serial, port);
  }
}

/**
 * Find the debuggable page to talk to: the foreground app's DevTools socket
 * (then any WebView, then whatever's there), forwarded to a free host port, and
 * its first real `page` target. On failure the forward is removed and
 * NoWebviewError thrown — the caller owns the forward only on success.
 */
async function resolvePage(
  tracker: DeviceTracker,
  serial: string
): Promise<{ port: number; socket: string; pkg: string | null; fg: string | null; page: CdpTarget & { webSocketDebuggerUrl: string } }> {
  const fg = await foregroundPackage(tracker, serial);
  const found = await listDevtoolsSockets(tracker, serial);
  if (found.length === 0) throw new NoWebviewError();

  const chosen =
    found.find((s) => s.pkg && s.pkg === fg) ??
    found.find((s) => s.socket.startsWith('webview_devtools_remote_')) ??
    found[0];

  const port = await findFreePort();
  adb(serial, 'forward', `tcp:${port}`, `localabstract:${chosen.socket}`);

  try {
    let targets: CdpTarget[];
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(4000) });
      targets = (await res.json()) as CdpTarget[];
    } catch (e) {
      // The socket exists but its DevTools HTTP endpoint didn't answer — the app
      // is backgrounded/closing, or another client holds the single DevTools slot.
      // That's "nothing to inspect", not a 500.
      logger.debug({ serial, socket: chosen.socket, err: String(e) }, 'DevTools /json unreachable');
      throw new NoWebviewError();
    }
    const page =
      targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && t.url && t.url !== 'about:blank') ??
      targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!page?.webSocketDebuggerUrl) throw new NoWebviewError();
    return { port, socket: chosen.socket, pkg: chosen.pkg, fg, page: page as CdpTarget & { webSocketDebuggerUrl: string } };
  } catch (err) {
    removeForward(serial, port);
    throw err;
  }
}

/**
 * Enable the inspector: find a debuggable WebView, forward it, connect CDP, and
 * read the WebView's on-screen bounds (for mapping taps). Idempotent — a second
 * enable rebuilds the session (the page may have changed).
 */
export async function enableInspect(
  tracker: DeviceTracker,
  serial: string
): Promise<{ target: { title: string; url: string }; boundsSource: BoundsSource; package: string }> {
  // Full DevTools holds the WebView's single DevTools slot — connecting here would
  // kick it out mid-debugging.
  if (devtools.has(serial)) throw new DevtoolsOpenError();
  await disableInspect(serial);
  sweepDevtoolsForwards(serial);

  const { port, socket, pkg, fg, page } = await resolvePage(tracker, serial);
  const chosen = { socket, pkg };

  try {
    const size = await screenSize(tracker, serial);
    const session: InspectSession = {
      serial,
      port,
      socket: chosen.socket,
      pkg: chosen.pkg ?? fg ?? 'unknown',
      ws: null as unknown as WebSocket,
      target: { title: page.title ?? '', url: page.url ?? '' },
      wv: null,
      boundsSource: 'fullscreen',
      physW: size.w,
      physH: size.h,
      dpr: 1,
      openedAt: Date.now(),
      nextId: 1,
      pending: new Map(),
      console: [],
    };
    try {
      await openCdp(page.webSocketDebuggerUrl, session);
    } catch (e) {
      logger.debug({ serial, err: String(e) }, 'CDP connect failed');
      throw new NoWebviewError();
    }

    // Accessibility domain for computed role/name (the DevTools "Accessibility"
    // pane); optional — if it fails, the panel just omits a11y.
    await cdpCall(session, 'Accessibility.enable').catch(() => {});
    // Runtime + Log: console.* calls, uncaught exceptions and browser log entries
    // start streaming in (buffered for the Console panel) only from here on.
    await cdpCall(session, 'Runtime.enable').catch(() => {});
    await cdpCall(session, 'Log.enable').catch(() => {});

    // dpr + viewport size from the page (viewport feeds the CDP fallback below).
    let iw = 0;
    let ih = 0;
    try {
      const meta = await cdpEvalJson(session, 'JSON.stringify({dpr:window.devicePixelRatio||1,iw:innerWidth,ih:innerHeight})');
      if (meta?.dpr) session.dpr = meta.dpr;
      if (meta?.iw) iw = meta.iw;
      if (meta?.ih) ih = meta.ih;
    } catch {
      /* dpr stays 1, iw/ih stay 0 → fullscreen fallback */
    }

    // WebView rectangle: exact node bounds first; then estimate from the page
    // viewport + system-bar insets (Compose/WebView apps give an empty UI tree);
    // last resort, assume the whole display.
    const fromTree = parseWebviewBounds(await uiTreeXml(tracker, serial, fg));
    if (fromTree) {
      session.wv = fromTree;
      session.boundsSource = 'uiautomator';
    } else if (iw > 0 && ih > 0) {
      const bars = await systemBars(tracker, serial);
      const wvW = Math.round(iw * session.dpr);
      const wvH = Math.round(ih * session.dpr);
      // Full-width when the viewport spans the display; otherwise centre it. The
      // content sits just above the nav bar, so bottom-anchoring recovers the top
      // offset (status bar + any native app bar) on its own.
      const left = size.w - wvW <= 2 ? 0 : Math.max(0, Math.round((size.w - wvW) / 2));
      const top = Math.max(0, Math.round(size.h - bars.nav - wvH));
      session.wv = { left, top, right: left + wvW, bottom: top + wvH };
      session.boundsSource = 'cdp';
    } else {
      session.wv = null;
      session.boundsSource = 'fullscreen';
    }

    sessions.set(serial, session);
    logger.info(
      { serial, socket: chosen.socket, pkg: session.pkg, boundsSource: session.boundsSource, dpr: session.dpr },
      'WebView inspector enabled'
    );
    return { target: session.target, boundsSource: session.boundsSource, package: session.pkg };
  } catch (err) {
    removeForward(serial, port);
    throw err;
  }
}

/**
 * The element under a screen fraction (0..1). Returns the node info plus a
 * highlight rectangle, also as screen fractions, so the browser draws it over the
 * scrcpy canvas without knowing any pixel scale.
 */
/**
 * Shape a raw element read into the panel response: node info, box model, and a
 * highlight rectangle in screen fractions (CSS px → physical px via the WebView
 * origin + dpr → fraction of the display), plus the node `path` for tree sync.
 */
function finishDetail(session: InspectSession, detail: any, ax: any): any {
  if (!detail) return { found: false };
  if (detail.dpr) session.dpr = detail.dpr;
  if (!detail.found) return { found: false };

  const wv = session.wv ?? { left: 0, top: 0, right: session.physW, bottom: session.physH };
  const dpr = session.dpr;
  const r = detail.rect;
  const toFrac = (physLeft: number, physTop: number, w: number, h: number) => ({
    left: physLeft / session.physW,
    top: physTop / session.physH,
    width: w / session.physW,
    height: h / session.physH,
  });

  return {
    found: true,
    node: {
      tag: detail.tag,
      id: detail.id,
      classes: detail.classes,
      attrs: detail.attrs,
      computed: detail.computed,
      crumb: detail.crumb,
      outer: detail.outer,
      text: detail.text || null,
      value: detail.value ?? null,
      a11y: ax,
    },
    box: detail.box,
    rect: { cssW: Math.round(r.w), cssH: Math.round(r.h) },
    highlight: toFrac(wv.left + r.x * dpr, wv.top + r.y * dpr, r.w * dpr, r.h * dpr),
    path: detail.path,
  };
}

/**
 * The element under a screen fraction (0..1). Returns the node info plus a
 * highlight rectangle, also as screen fractions, so the browser draws it over the
 * scrcpy canvas without knowing any pixel scale.
 */
export async function inspectAt(serial: string, fx: number, fy: number): Promise<any> {
  const session = sessions.get(serial);
  if (!session) throw new InspectNotEnabledError();
  const wv = session.wv ?? { left: 0, top: 0, right: session.physW, bottom: session.physH };
  const cssX = (fx * session.physW - wv.left) / session.dpr;
  const cssY = (fy * session.physH - wv.top) / session.dpr;
  const res = await readElement(session, pickLocate(cssX, cssY));
  if (!res) return { found: false };
  return finishDetail(session, res.detail, res.ax);
}

/** Details + highlight for the node reached by a child-index path (DOM-tree click). */
export async function inspectNode(serial: string, path: number[]): Promise<any> {
  const session = sessions.get(serial);
  if (!session) throw new InspectNotEnabledError();
  const res = await readElement(session, pathLocate(path));
  if (!res) return { found: false };
  return finishDetail(session, res.detail, res.ax);
}

/** The whole page's element tree (capped), for the DOM-tree view. */
export async function inspectTree(serial: string): Promise<any> {
  const session = sessions.get(serial);
  if (!session) throw new InspectNotEnabledError();
  const data = await cdpEvalJson(session, treeExpression(4000));
  return data ?? { tree: null, truncated: false, count: 0 };
}

/** The buffered console/exception/log entries (Console panel polls this). */
export function inspectConsole(serial: string): { entries: ConsoleEntry[] } {
  const session = sessions.get(serial);
  if (!session) throw new InspectNotEnabledError();
  return { entries: session.console.slice(-300) };
}

/** Run an expression in the page (Console REPL) and return a formatted result. */
export async function inspectConsoleEval(serial: string, expression: string): Promise<any> {
  const session = sessions.get(serial);
  if (!session) throw new InspectNotEnabledError();
  const res = await cdpCall(session, 'Runtime.evaluate', {
    expression,
    returnByValue: false,
    generatePreview: true,
    userGesture: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    return { isError: true, result: res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'Error' };
  }
  return { isError: false, result: previewArg(res.result) };
}

/** Clear the buffered console entries. */
export function inspectConsoleClear(serial: string): { ok: boolean } {
  const session = sessions.get(serial);
  if (!session) throw new InspectNotEnabledError();
  session.console = [];
  return { ok: true };
}

/** localStorage, sessionStorage and cookies of the page (Application/storage panel). */
export async function inspectStorage(serial: string): Promise<any> {
  const session = sessions.get(serial);
  if (!session) throw new InspectNotEnabledError();
  let local: Record<string, string> = {};
  let sess: Record<string, string> = {};
  try {
    const data = await cdpEvalJson(session, 'JSON.stringify({l:Object.assign({},localStorage),s:Object.assign({},sessionStorage)})');
    local = data?.l ?? {};
    sess = data?.s ?? {};
  } catch {
    // Storage can be blocked (e.g. third-party context) — leave empty.
  }
  let cookies: any[] = [];
  try {
    const res = await cdpCall(session, 'Storage.getCookies', {});
    cookies = (res?.cookies ?? []).map((c: any) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      expires: c.expires,
      httpOnly: c.httpOnly,
      secure: c.secure,
      sameSite: c.sameSite,
    }));
  } catch {
    /* cookies optional */
  }
  return { local, session: sess, cookies };
}

/** Clear localStorage, sessionStorage and cookies (reset between tests). */
export async function inspectStorageClear(serial: string): Promise<any> {
  const session = sessions.get(serial);
  if (!session) throw new InspectNotEnabledError();
  await cdpEvalJson(session, 'try{localStorage.clear();sessionStorage.clear();}catch(e){}; "ok"').catch(() => {});
  await cdpCall(session, 'Storage.clearCookies', {}).catch(() => {});
  return { ok: true };
}

/** Status for the UI (whether a live session exists and against what). */
export function inspectStatus(serial: string): { enabled: boolean; target?: { title: string; url: string }; boundsSource?: BoundsSource; package?: string } {
  const s = sessions.get(serial);
  if (!s) return { enabled: false };
  return { enabled: true, target: s.target, boundsSource: s.boundsSource, package: s.pkg };
}

/** Tear down: close CDP, drop the forward. Safe to call when nothing is enabled. */
export async function disableInspect(serial: string): Promise<void> {
  const session = sessions.get(serial);
  if (!session) {
    // Nothing live — still clear forwards orphaned by a restart or a dead page
    // (the session end and leaving the tab both come through here).
    sweepDevtoolsForwards(serial);
    return;
  }
  sessions.delete(serial);
  for (const p of session.pending.values()) {
    clearTimeout(p.timer);
    p.reject(new Error('inspector disabled'));
  }
  session.pending.clear();
  try {
    session.ws?.close();
  } catch {
    /* ignore */
  }
  try {
    execSync(`adb -s ${serial} forward --remove tcp:${session.port}`, { stdio: 'pipe' });
  } catch {
    /* already gone */
  }
  logger.info({ serial }, 'WebView inspector disabled');
}

// --- Full Chrome DevTools, proxied ------------------------------------------
//
// The real DevTools frontend (opened in the user's browser) speaks CDP over one
// WebSocket. The provider API is localhost-only, so that socket rides the phone's
// stream port (`/devtools/<ticket>`, see worker.ts) and is piped verbatim to the
// page target here. A WebView's DevTools socket takes one client at a time, so
// DevTools TAKES OVER from the in-farm inspector; the inspector refuses to enable
// (409 devtools_open) until DevTools closes.

interface DevtoolsLink {
  port: number;
  wsPath: string;
  target: { title: string; url: string };
  pkg: string | null;
  client: WebSocket | null;
  upstream: WebSocket | null;
  expiry: NodeJS.Timeout | null;
  /** The ticket that first attached; it re-admits the frontend's own reconnects. */
  ticket: string | null;
}

const devtools = new Map<string, DevtoolsLink>();

/**
 * The frontend drops and reopens its socket on its own (right after start, and on
 * "Reconnect DevTools"), but the one-time ticket is spent by then. Within this
 * window after a frontend disconnect the same ticket gets back in; after it, the
 * link closes and the inspector can take the WebView again.
 */
const DEVTOOLS_RECONNECT_MS = 30_000;

/** How long a prepared target waits for the frontend to connect (ticket TTL is 60 s). */
const DEVTOOLS_CONNECT_MS = 90_000;

/**
 * Chromium revision of the page's DevTools backend, for loading the matching
 * frontend build. `/json` usually carries it in `devtoolsFrontendUrl`
 * (`…/serve_rev/@<hash>/…`); otherwise `/json/version` has `WebKit-Version`
 * as `537.36 (@<hash>)`.
 */
async function frontendRevision(port: number, page: CdpTarget): Promise<string | null> {
  const fromUrl = /@([0-9a-f]{7,40})/.exec(page.devtoolsFrontendUrl ?? '');
  if (fromUrl) return fromUrl[1];
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) });
    const v = (await res.json()) as Record<string, string>;
    const m = /@([0-9a-f]{7,40})/.exec(v['WebKit-Version'] ?? '');
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/**
 * Pick the page and keep its forward ready for the DevTools frontend to attach.
 * Closes the in-farm inspector (single DevTools slot) and any previous DevTools
 * link. The link expires if nobody connects in time.
 */
export async function prepareDevtools(
  tracker: DeviceTracker,
  serial: string
): Promise<{ target: { title: string; url: string }; package: string | null; revision: string | null }> {
  closeDevtools(serial);
  await disableInspect(serial);
  sweepDevtoolsForwards(serial);

  const { port, pkg, page } = await resolvePage(tracker, serial);
  const revision = await frontendRevision(port, page);
  const link: DevtoolsLink = {
    port,
    wsPath: new URL(page.webSocketDebuggerUrl).pathname,
    target: { title: page.title ?? '', url: page.url ?? '' },
    pkg,
    client: null,
    upstream: null,
    expiry: null,
    ticket: null,
  };
  link.expiry = setTimeout(() => {
    if (devtools.get(serial) === link && !link.client) closeDevtools(serial);
  }, DEVTOOLS_CONNECT_MS);
  devtools.set(serial, link);
  logger.info({ serial, pkg, url: link.target.url, revision }, 'DevTools target prepared');
  return { target: link.target, package: pkg, revision };
}

/**
 * Pipe an authorized frontend WebSocket to the prepared page target. Frames pass
 * through unchanged (text stays text) — the frontend and the page negotiate CDP
 * between themselves. Either side closing ends the link and frees the slot.
 */
export function attachDevtools(serial: string, client: WebSocket, ticket?: string): void {
  const link = devtools.get(serial);
  if (!link || link.client) {
    // 1013 = try again later: nothing prepared (expired) or already attached.
    client.close(1013, 'no devtools target');
    return;
  }
  if (link.expiry) clearTimeout(link.expiry);
  link.expiry = null;
  link.client = client;
  if (ticket && !link.ticket) link.ticket = ticket;

  const upstream = new WebSocket(`ws://127.0.0.1:${link.port}${link.wsPath}`, {
    perMessageDeflate: false,
    maxPayload: 256 * 1024 * 1024,
  });
  link.upstream = upstream;
  const queued: { data: WebSocket.RawData; isBinary: boolean }[] = [];

  client.on('message', (data, isBinary) => {
    if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
    else queued.push({ data, isBinary });
  });
  upstream.on('open', () => {
    for (const m of queued) upstream.send(m.data, { binary: m.isBinary });
    queued.length = 0;
  });
  upstream.on('message', (data, isBinary) => {
    if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
  });

  const end = (why: string) => {
    if (devtools.get(serial) !== link) return;
    logger.info({ serial, why }, 'DevTools detached');
    closeDevtools(serial);
  };
  // Frontend gone: keep the link (and the forward) briefly for its reconnect; a
  // fresh page socket opens on reattach.
  const frontendGone = (why: string) => {
    if (devtools.get(serial) !== link || link.client !== client) return;
    logger.info({ serial, why }, 'DevTools frontend disconnected — waiting for reconnect');
    link.client = null;
    link.upstream = null;
    upstream.removeAllListeners('close');
    upstream.removeAllListeners('error');
    upstream.on('error', () => {});
    try {
      upstream.close();
    } catch {
      /* ignore */
    }
    link.expiry = setTimeout(() => {
      if (devtools.get(serial) === link && !link.client) end('no reconnect');
    }, DEVTOOLS_RECONNECT_MS);
  };
  client.on('close', () => frontendGone('frontend closed'));
  client.on('error', () => frontendGone('frontend error'));
  upstream.on('close', () => end('page closed'));
  upstream.on('error', (e) => end(`page error: ${String(e)}`));
  logger.info({ serial, url: link.target.url }, 'DevTools attached');
}

/** Drop the DevTools link: close both sockets, remove the forward. Idempotent. */
export function closeDevtools(serial: string): void {
  const link = devtools.get(serial);
  if (!link) return;
  devtools.delete(serial);
  if (link.expiry) clearTimeout(link.expiry);
  for (const ws of [link.client, link.upstream]) {
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
  }
  removeForward(serial, link.port);
}

/** Whether this ticket already opened the current link (the frontend reconnecting). */
export function devtoolsAcceptsTicket(serial: string, ticket: string): boolean {
  const link = devtools.get(serial);
  return !!link && !!link.ticket && link.ticket === ticket && !link.client;
}

export function devtoolsStatus(serial: string): { open: boolean; attached: boolean; target?: { title: string; url: string } } {
  const link = devtools.get(serial);
  if (!link) return { open: false, attached: false };
  return { open: true, attached: !!link.client, target: link.target };
}

/** Test seam: a prepared link without adb (port + page path of a fake CDP server). */
export const __testing = {
  prepareLink(serial: string, port: number, wsPath: string): void {
    devtools.set(serial, {
      port,
      wsPath,
      target: { title: '', url: '' },
      pkg: null,
      client: null,
      upstream: null,
      expiry: null,
      ticket: null,
    });
  },
};
