/**
 * Session action log — registry and file writing.
 *
 * The module's public surface: the rest of the provider calls only these three
 * functions. `recordAction` is the hot path (fired from `worker.ts:handleInput`
 * on every touch), so when the device isn't being recorded it ends at a single
 * map lookup — zero cost when the module is off.
 *
 * WHETHER to record is decided by the server (the `artifacts.actions.enabled`
 * setting) via a call to `startActionRecording`. The provider stays dumb: it
 * records when told to — exactly like logcat.
 *
 * The key is the serial, not the session id: a device has one session at a
 * time, and `recordAction` only knows the serial. `stop` checks the session id
 * so a late close after the phone was taken over doesn't cut off a new session.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createGzip } from 'node:zlib';
import pino from 'pino';
import { artifactsDir } from '../android/logcat-capture.js';
import { fromControlMessage, formatEntry, formatElement, type RecordResult } from './recorder.js';
import { describeHitElement } from './namer.js';

const logger = pino({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
});

/** Hard limit — looping automation that clicks endlessly won't flood the disk. */
const MAX_BYTES = 50 * 1024 * 1024;

/**
 * Where to get the UI tree for naming an element. Swappable by design: phase 2a
 * can plug in a lazy `uiautomator dump`, phase 2b a daemon with a persistent
 * `UiAutomation`. When no source is set (or the daemon doesn't answer), the log
 * stays at phase 1: the action trace alone, without names. Nothing breaks.
 */
export type TreeSource = (serial: string) => Promise<string | null>;

let treeSource: TreeSource | null = null;

export function setTreeSource(fn: TreeSource | null): void {
  treeSource = fn;
}

interface State {
  serial: string;
  sessionId: string;
  filePath: string;
  startedAt: number;
  gzip: ReturnType<typeof createGzip>;
  out: fs.WriteStream;
  eventCount: number;
  rawBytes: number;
  truncated: boolean;
  /** Closed — writes arriving late after `gzip.end()` are rejected. */
  closed: boolean;
  /** Sequential action number — links the raw entry to the appended name. */
  lastId: number;
  /** Whether a tree dump is already in progress for this device (best-effort: one at a time). */
  naming: boolean;
  /**
   * What's known about the last-touched field — drives text redaction.
   *
   * `nieznane` is the safe state (we redact): that's where we start and where we
   * return after every touch, until a dump confirms the field is plain.
   * `zwykle` (a confirmed text field with no password flag) is the only state
   * in which typed text reaches the log in the clear.
   */
  passwordState: 'nieznane' | 'haslo' | 'zwykle';
  /** Whether to hide text from password fields (farm setting; off by default in tests). */
  redactPassword: boolean;
}

const active = new Map<string, State>();

export async function startActionRecording(
  serial: string,
  sessionId: string,
  opts: { redactPassword?: boolean } = {}
): Promise<boolean> {
  const existing = active.get(serial);
  if (existing) {
    if (existing.sessionId === sessionId) return true;
    // Leftover from a session closed by another path or after a server restart.
    await stopActionRecording(serial, existing.sessionId);
  }

  const dir = artifactsDir();
  await fsp.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `actions-${sessionId}.jsonl.gz`);

  const gzip = createGzip();
  const out = fs.createWriteStream(filePath);
  gzip.pipe(out);

  // An unhandled "error" on the stream brings down the whole provider process
  // along with every phone — a broken log for one session has no right to that.
  gzip.on('error', (err) =>
    logger.error({ err, serial, sessionId }, 'Action log stream error')
  );
  out.on('error', (err) =>
    logger.error({ err, serial, sessionId }, 'Action log write error')
  );

  active.set(serial, {
    serial,
    sessionId,
    filePath,
    startedAt: Date.now(),
    gzip,
    out,
    eventCount: 0,
    rawBytes: 0,
    truncated: false,
    closed: false,
    lastId: 0,
    naming: false,
    passwordState: 'nieznane',
    // Protect by default (safer for a direct call); the server passes the farm
    // setting's value anyway, which is off in tests.
    redactPassword: opts.redactPassword ?? true,
  });
  logger.info({ serial, sessionId }, 'Started action log');
  return true;
}

/** Write a single line, enforcing the limit. Returns false when nothing was written. */
function saveLines(state: State, line: string): boolean {
  if (state.truncated || state.closed || state.gzip.writableEnded) return false;
  state.rawBytes += Buffer.byteLength(line);
  if (state.rawBytes > MAX_BYTES) {
    state.truncated = true;
    logger.warn(
      { serial: state.serial, sessionId: state.sessionId },
      'Action log exceeded the limit — stopped'
    );
    return false;
  }
  state.gzip.write(line);
  return true;
}

/** Hot path: no-op when this device isn't being recorded. */
export function recordAction(serial: string, msg: unknown): void {
  const state = active.get(serial);
  if (!state || state.truncated || state.closed || state.gzip.writableEnded) {
    return;
  }

  let entry = fromControlMessage(msg);
  if (!entry) return;

  // Every touch invalidates what we know about the field: until a dump confirms
  // the new field is plain, typed text is hidden. Without this, touching a
  // password field just before typing could let the password through in the
  // clear before the dump returns.
  if (entry.type === 'touch' && entry.action === 'down' && treeSource) {
    state.passwordState = 'nieznane';
  }

  // Text redaction. Only when enabled in settings and a tree source exists
  // (otherwise we can't recognize fields). Fail-safe: in the clear only on a
  // certain "zwykle"; password and "nieznane" are hidden.
  if (
    entry.type === 'text' &&
    state.redactPassword &&
    treeSource &&
    state.passwordState !== 'zwykle'
  ) {
    entry = { type: 'text', hidden: true };
  }

  const id = ++state.lastId;
  const ts = Date.now();
  if (!saveLines(state, formatEntry({ id, ts, ...entry }))) return;
  state.eventCount++;

  // The element name is an extra: the raw entry is already on disk. We append it
  // as a separate line with the same `id`, so a failure or missing source leaves
  // the log at the action trace alone rather than corrupting it.
  if (
    treeSource &&
    entry.type === 'touch' &&
    entry.action === 'down' &&
    entry.x !== undefined &&
    entry.y !== undefined
  ) {
    scheduleNaming(state, id, ts, entry.x, entry.y);
  }
}

/**
 * Naming in the background — never blocks control. We dump the tree at the
 * moment of touch (on "down", before "up" switches the screen) and append the
 * hit element.
 *
 * One dump at a time per device: with fast tapping some touches end up unnamed,
 * and that's intended — a lazy dump can't keep up, and the phase-2b daemon
 * speeds it up anyway. Best-effort, never at the session's expense.
 */
function scheduleNaming(
  state: State,
  id: number,
  ts: number,
  x: number,
  y: number
): void {
  if (state.naming || !treeSource) return;
  state.naming = true;
  const source = treeSource;
  void (async () => {
    try {
      const xml = await source(state.serial);
      if (!xml) return;
      const element = describeHitElement(xml, x, y);
      if (!element) return;

      // Password-field latch. We set "zwykle" only for a confirmed text field
      // with no password flag — otherwise the safe "nieznane" stays (set on
      // touch), so further text is hidden.
      if (element.password) state.passwordState = 'haslo';
      else if (element.textField) state.passwordState = 'zwykle';

      saveLines(state, formatElement(id, ts, element));
    } catch {
      // The name is an extra — its absence has no right to interrupt anything.
    } finally {
      state.naming = false;
    }
  })();
}

/**
 * Closes the file. We wait for the stream to close — otherwise the file can be
 * cut mid-gzip-block and won't decompress despite a sensible size.
 */
export async function stopActionRecording(
  serial: string,
  sessionId: string
): Promise<RecordResult | null> {
  const state = active.get(serial);
  if (!state || state.sessionId !== sessionId) return null;
  active.delete(serial);

  state.closed = true;
  await new Promise<void>((resolve) => {
    state.out.on('close', () => resolve());
    state.out.on('error', () => resolve());
    state.gzip.end();
  });

  let sizeBytes = 0;
  try {
    sizeBytes = (await fsp.stat(state.filePath)).size;
  } catch {
    return null;
  }

  logger.info(
    { serial, sessionId, sizeBytes, events: state.eventCount },
    'Finished action log'
  );

  return {
    filePath: state.filePath,
    sizeBytes,
    eventCount: state.eventCount,
    truncated: state.truncated,
  };
}
