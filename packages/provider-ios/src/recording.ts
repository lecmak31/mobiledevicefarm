import fs from 'node:fs';
import os from 'node:os';
import { createGzip, gunzipSync } from 'node:zlib';

/**
 * iOS session action log — a standalone counterpart of Android's `recording/`
 * module. Logs tester actions (tap/swipe/text/key) to a gzipped NDJSON per
 * session and attaches the name of the tapped element from the XCUITest tree
 * (WDA `/source`). Output format matches Android's (English keys), so the
 * server's artifact layer and view are shared.
 *
 * The file stays on the provider; the server keeps only a pointer. Nothing here
 * may bring the session down — the log is an add-on (we swallow errors).
 */

const MAX_BYTES = 50 * 1024 * 1024; // hard limit on the log size

export function artifactsDir(): string {
  return process.env.ARTIFACTS_DIR ?? `${os.tmpdir()}/mdf-artifacts`;
}

/** XCUITest tree node from WDA /source (the same fields as in the Inspector). */
export interface WdaNode {
  type?: string;
  name?: string;
  label?: string;
  value?: string;
  rect?: { x: number; y: number; width: number; height: number };
  isVisible?: string | boolean;
  isEnabled?: string | boolean;
  children?: WdaNode[];
}

/** Injected tree source (WDA /source) — like Android's ZrodloDrzewa. */
type TreeSource = (udid: string) => Promise<WdaNode | null>;
let treeSource: TreeSource = async () => null;
export function setTreeSource(fn: TreeSource): void {
  treeSource = fn;
}

interface State {
  gzip: ReturnType<typeof createGzip>;
  ws: fs.WriteStream;
  sessionId: string;
  path: string;
  nextId: number;
  count: number;
  bytes: number;
  exceeded: boolean;
  redact: boolean;
  /** Last touched field: password / normal / unknown — for text redaction. */
  lastField: 'password' | 'normal' | 'unknown';
  labeling: boolean; // one tree dump at a time
  /** The last tree, fetched while input was idle — taps are labelled from it. */
  tree: WdaNode | null;
  treeAt: number;
  lastInputAt: number;
  refresher: ReturnType<typeof setInterval>;
}

/**
 * The tree is fetched only after this long without input. WDA serves one request
 * at a time and `/source` takes 1–2 s on an iPhone, so fetching it after every
 * gesture (as before) made the next gesture wait — the "laggy" preview. A tree
 * from just before the tap is also the right one: it shows what was under the finger.
 */
export const TREE_IDLE_MS = 1500;

/**
 * Element names are OFF by default: on some screens (a system sheet, a long list)
 * WDA `/source` takes 30 s and more, and WDA answers nothing else meanwhile — the
 * tester's gestures timed out (measured on iPhone 17). Aborting the fetch on our
 * side doesn't stop WDA. Without names the log keeps coordinates, and typed text
 * is hidden whenever redaction is on (the field is unknown). `IOS_ACTION_LABELS=1`
 * turns names back on at that cost.
 */
export const labelsEnabled = () => process.env.IOS_ACTION_LABELS === '1';
const TREE_TICK_MS = 500;

/** Whether the cached tree should be refreshed now (pure — see the refresher). */
export function treeRefreshDue(now: number, lastInputAt: number, treeAt: number, busy: boolean): boolean {
  if (busy) return false;
  if (now - lastInputAt < TREE_IDLE_MS) return false;
  return treeAt <= lastInputAt; // the screen may have changed since the last fetch
}

/** Marks input on the phone (call BEFORE sending it): no tree fetch competes with it. */
export function noteInput(udid: string): void {
  const s = active.get(udid);
  if (s) s.lastInputAt = Date.now();
}

async function refreshTree(udid: string, s: State): Promise<void> {
  if (!treeRefreshDue(Date.now(), s.lastInputAt, s.treeAt, s.labeling)) return;
  s.labeling = true;
  const startedAt = Date.now();
  try {
    const tree = await treeSource(udid);
    if (active.get(udid) !== s) return;
    // Input arrived during the fetch: the tree may already be the next screen — keep it
    // but leave it marked stale so another idle gap refreshes it.
    if (tree) { s.tree = tree; s.treeAt = s.lastInputAt > startedAt ? startedAt - 1 : Date.now(); }
  } catch {
    // best-effort
  } finally {
    s.labeling = false;
  }
}

const active = new Map<string, State>();

/** Whether the phone is being recorded right now (for a cheap hot-path guard). */
export function isRecording(udid: string): boolean {
  return active.has(udid);
}

function time(ts: number): string {
  const d = new Date(ts);
  const p = (n: number, s = 2) => String(n).padStart(s, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function writeLine(s: State, object: Record<string, unknown>): void {
  if (s.exceeded) return;
  const line = JSON.stringify(object) + '\n';
  s.bytes += Buffer.byteLength(line);
  if (s.bytes > MAX_BYTES) { s.exceeded = true; return; }
  s.gzip.write(line);
}

export function startRecording(udid: string, sessionId: string, redact: boolean): boolean {
  try {
    fs.mkdirSync(artifactsDir(), { recursive: true });
    const path = `${artifactsDir()}/actions-${sessionId}.jsonl.gz`;
    const ws = fs.createWriteStream(path);
    const gzip = createGzip();
    gzip.pipe(ws);
    gzip.on('error', () => {}); // a broken log must not kill the provider
    ws.on('error', () => {});
    const state: State = {
      gzip, ws, sessionId, path: path, nextId: 1, count: 0, bytes: 0,
      exceeded: false, redact: redact, lastField: 'unknown', labeling: false,
      tree: null, treeAt: 0, lastInputAt: 0,
      refresher: setInterval(() => { if (labelsEnabled()) void refreshTree(udid, state); }, TREE_TICK_MS),
    };
    state.refresher.unref?.();
    active.set(udid, state);
    return true;
  } catch {
    return false;
  }
}

/** Short XCUITest type (without the prefix). */
function elType(w: WdaNode): string {
  return (w.type ?? '').replace('XCUIElementType', '');
}
function isPassword(w: WdaNode): boolean {
  return elType(w) === 'SecureTextField';
}
function isField(w: WdaNode): boolean {
  const t = elType(w);
  return t === 'TextField' || t === 'SecureTextField' || t === 'TextView' || t === 'SearchField';
}

/** Whether the node is disabled (WDA returns a string or bool, as with isVisible). */
function isDisabled(w: WdaNode): boolean {
  return w.isEnabled === false || w.isEnabled === 'false';
}

/**
 * Screen size from the tree itself (the largest corner) — like on the Android
 * side. This way we normalize the element rect with the same measure the
 * coordinates came in, regardless of orientation.
 */
function screenSize(root: WdaNode): { width: number; height: number } {
  let width = 0;
  let height = 0;
  const visit = (w: WdaNode) => {
    const r = w.rect;
    if (r) {
      if (r.x + r.width > width) width = r.x + r.width;
      if (r.y + r.height > height) height = r.y + r.height;
    }
    (w.children ?? []).forEach(visit);
  };
  visit(root);
  return { width, height };
}

/** The smallest visible node containing point (x,y) in screen points. */
function hitTest(root: WdaNode, x: number, y: number): WdaNode | null {
  let best: WdaNode | null = null;
  let bestField = Infinity;
  const visit = (w: WdaNode) => {
    const r = w.rect;
    if (r && w.isVisible !== false && w.isVisible !== 'false'
      && x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) {
      const field = r.width * r.height;
      if (field <= bestField) { bestField = field; best = w; }
    }
    (w.children ?? []).forEach(visit);
  };
  visit(root);
  return best;
}

/** Best-effort attach of the element name, from the tree cached before the tap (no WDA call). */
async function labelElement(s: State, udid: string, id: number, ts: number, x: number, y: number): Promise<void> {
  try {
    const tree = s.tree;
    if (!tree) { s.lastField = 'unknown'; return; }
    const w = hitTest(tree, x, y);
    if (!w) { s.lastField = 'unknown'; return; }
    const password = isPassword(w);
    s.lastField = isField(w) ? (password ? 'password' : 'normal') : 'unknown';
    if (active.get(udid) !== s) return; // the session changed in the meantime
    const { width, height } = screenSize(tree);
    const r = w.rect;
    const kw = (v: number) => Math.round(v * 1000) / 1000;
    const bounds =
      r && width && height
        ? { x: kw(r.x / width), y: kw(r.y / height), w: kw(r.width / width), h: kw(r.height / height) }
        : undefined;
    writeLine(s, {
      time: time(ts), id, ts,
      element: {
        name: w.label || w.name || null,
        class: elType(w) || null,
        // We never store the password field's contents.
        text: password ? null : (w.value || null),
        password: password || undefined,
        textField: isField(w) || undefined,
        // Only when disabled — a trace of tapping a dead control.
        enabled: isDisabled(w) ? false : undefined,
        bounds,
      },
    });
  } catch {
    s.lastField = 'unknown';
  }
}

export interface InputAction {
  type: 'tap' | 'swipe' | 'text' | 'key' | 'press';
  x?: number; y?: number;           // screen points (tap/swipe start)
  x2?: number; y2?: number;         // swipe end
  width?: number; height?: number;      // screen dimensions for 0..1 normalization
  text?: string;
  key?: string;                 // button/key name
}

/** Hot path — no-op when the phone isn't being recorded. */
export function recordAction(udid: string, a: InputAction): void {
  const s = active.get(udid);
  if (!s) return;
  const ts = Date.now();
  const id = s.nextId++;
  const norm = (v: number | undefined, dimension: number | undefined) =>
    v != null && dimension ? Math.round((v / dimension) * 1000) / 1000 : undefined;

  if (a.type === 'tap') {
    s.lastField = 'unknown';
    writeLine(s, { time: time(ts), id, ts, type: 'touch', action: 'down', x: norm(a.x, a.width), y: norm(a.y, a.height) });
    if (a.x != null && a.y != null) void labelElement(s, udid, id, ts, a.x, a.y);
  } else if (a.type === 'press') {
    // Long press — same point as a tap, but with a marker (context menu).
    s.lastField = 'unknown';
    writeLine(s, { time: time(ts), id, ts, type: 'touch', action: 'down', longPress: true, x: norm(a.x, a.width), y: norm(a.y, a.height) });
    if (a.x != null && a.y != null) void labelElement(s, udid, id, ts, a.x, a.y);
  } else if (a.type === 'swipe') {
    s.lastField = 'unknown';
    writeLine(s, {
      time: time(ts), id, ts, type: 'scroll',
      x: norm(a.x, a.width), y: norm(a.y, a.height),
      scrollX: norm((a.x2 ?? 0) - (a.x ?? 0), a.width), scrollY: norm((a.y2 ?? 0) - (a.y ?? 0), a.height),
    });
    if (a.x != null && a.y != null) void labelElement(s, udid, id, ts, a.x, a.y);
  } else if (a.type === 'text') {
    // Redaction: when the last field is a password (or unknown with redaction on).
    const hide = s.redact && s.lastField !== 'normal';
    writeLine(s, hide
      ? { time: time(ts), id, ts, type: 'text', hidden: true }
      : { time: time(ts), id, ts, type: 'text', text: a.text ?? '' });
  } else if (a.type === 'key') {
    writeLine(s, { time: time(ts), id, ts, type: 'key', keyCode: a.key ?? null });
  }
  s.count++;
}

export interface RecordingResult {
  sizeBytes: number;
  eventCount: number;
  truncated: boolean;
}

export async function stopRecording(udid: string, sessionId: string): Promise<RecordingResult | null> {
  const s = active.get(udid);
  // A late stop after the phone was handed over must not cut off a new session.
  if (!s || s.sessionId !== sessionId) return null;
  clearInterval(s.refresher);
  active.delete(udid);
  await new Promise<void>((resolve) => {
    s.ws.on('close', () => resolve());
    s.gzip.end();
  });
  let sizeBytes = 0;
  try { sizeBytes = fs.statSync(s.path).size; } catch {}
  return { sizeBytes, eventCount: s.count, truncated: s.exceeded };
}

/** Serves the DECOMPRESSED log (NDJSON) — gzip confused browsers. */
export function readActionLog(sessionId: string): Buffer | null {
  try {
    return gunzipSync(fs.readFileSync(`${artifactsDir()}/actions-${sessionId}.jsonl.gz`));
  } catch {
    return null;
  }
}

/** Deletes log files older than `days`. */
export function prune(days: number): void {
  try {
    const threshold = Date.now() - days * 24 * 60 * 60 * 1000;
    for (const f of fs.readdirSync(artifactsDir())) {
      if (!f.startsWith('actions-')) continue;
      const p = `${artifactsDir()}/${f}`;
      try { if (fs.statSync(p).mtimeMs < threshold) fs.unlinkSync(p); } catch {}
    }
  } catch {}
}
