import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import path from 'node:path';
import pino from 'pino';

const exec = promisify(execFile);

const logger = pino({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
});

/**
 * Fast UI-tree source: a daemon with a persistent UiAutomation connection.
 *
 * The daemon client from `packages/uidump` (built to `vendor/mdf-uidump.jar`).
 * It pushes the jar, runs it via `adb shell app_process` and keeps the process
 * alive, so later dumps cost tens of ms rather than seconds. Same `adb shell`
 * as logcat — no adbkit, no ports.
 *
 * Everything is best-effort: if the daemon fails to push, fails to start, or
 * goes quiet, `daemonDumpTree` returns `null` and the provider falls back to the
 * lazy dump. Nothing here may bring down a session.
 */

const JAR_LOCAL = path.resolve(import.meta.dirname, '../../../../vendor/mdf-uidump.jar');
const JAR_REMOTE = '/data/local/tmp/mdf-uidump.jar';

const READY = '---MDF-READY---';
const END = '---MDF-END---';

const START_TIMEOUT_MS = 8000;
const DUMP_TIMEOUT_MS = 3000;
/** Safety valve for a tree from a looping app — we don't keep megabytes in the buffer. */
const MAX_XML_BYTES = 8 * 1024 * 1024;

interface Daemon {
  proc: ChildProcess;
  buffer: string;
  xml: string;
  ready: boolean;
  waitReady: (() => void) | null;
  pending: { resolve: (v: string | null) => void; timer: ReturnType<typeof setTimeout> } | null;
}

const daemons = new Map<string, Daemon>();
/** Starts in progress (push + boot take seconds) — a second caller waits for the same one. */
const starting = new Map<string, Promise<boolean>>();
/** Daemons the action log holds: a one-off reader (dump, audit) must not stop them. */
const kept = new Set<string>();

function processLines(d: Daemon, line: string): void {
  if (line === READY) {
    d.ready = true;
    if (d.waitReady) {
      d.waitReady();
      d.waitReady = null;
    }
    return;
  }
  if (line === END) {
    if (d.pending) {
      clearTimeout(d.pending.timer);
      const xml = d.xml;
      d.pending.resolve(xml || null);
      d.pending = null;
    }
    d.xml = '';
    return;
  }
  // A plain line is the (whole) XML — the daemon prints it on a single line.
  d.xml += line;
}

function handleData(d: Daemon, chunk: string): void {
  d.buffer += chunk;
  if (d.buffer.length > MAX_XML_BYTES) {
    // The frame got out of sync or the tree is absurd — cut, don't grow.
    d.buffer = '';
    d.xml = '';
    return;
  }
  let idx: number;
  while ((idx = d.buffer.indexOf('\n')) >= 0) {
    const line = d.buffer.slice(0, idx).replace(/\r$/, '');
    d.buffer = d.buffer.slice(idx + 1);
    processLines(d, line);
  }
}

async function uploadJar(serial: string): Promise<void> {
  await exec('adb', ['-s', serial, 'push', JAR_LOCAL, JAR_REMOTE]);
}

/**
 * Pushes and starts the daemon for a device (lazily, at recording start), and
 * resolves once it is READY — also for a caller arriving mid-start, who used to
 * get `true` for a daemon that couldn't answer yet. `keep` = the action log holds
 * it until `stopDaemon`. `false` = it failed; the provider copes via the lazy dump.
 */
export function startDaemon(serial: string, opts: { keep?: boolean } = {}): Promise<boolean> {
  if (opts.keep) kept.add(serial);
  const inFlight = starting.get(serial);
  if (inFlight) return inFlight;
  if (isDaemonRunning(serial)) return Promise.resolve(true);
  const started = boot(serial).finally(() => starting.delete(serial));
  starting.set(serial, started);
  return started;
}

/** Whether a daemon exists or is starting — i.e. someone else already owns it. */
export function daemonOwned(serial: string): boolean {
  return daemons.has(serial) || starting.has(serial);
}

/** Whether the action log holds the daemon (see `startDaemon` `keep`). */
export function daemonKept(serial: string): boolean {
  return kept.has(serial);
}

async function boot(serial: string): Promise<boolean> {
  if (daemons.has(serial)) return true;
  if (!existsSync(JAR_LOCAL)) {
    logger.warn({ JAR_LOCAL }, 'Missing vendor/mdf-uidump.jar — naming daemon disabled');
    return false;
  }

  try {
    await uploadJar(serial);
  } catch (err) {
    logger.warn({ err, serial }, 'Failed to push the dump daemon');
    return false;
  }

  // `2>/dev/null`: adb merges stdout and stderr into one stream, and a log line
  // on stderr would corrupt the response frame. All communication goes on stdout.
  const proc = spawn(
    'adb',
    [
      '-s',
      serial,
      'shell',
      `CLASSPATH=${JAR_REMOTE} app_process /system/bin dev.mdf.uidump.Main 2>/dev/null`,
    ],
    { stdio: ['pipe', 'pipe', 'ignore'] }
  );

  const d: Daemon = {
    proc,
    buffer: '',
    xml: '',
    ready: false,
    waitReady: null,
    pending: null,
  };

  proc.stdout?.on('data', (chunk: Buffer) => handleData(d, chunk.toString('utf-8')));
  const tidy = () => {
    daemons.delete(serial);
    if (d.pending) {
      clearTimeout(d.pending.timer);
      d.pending.resolve(null);
      d.pending = null;
    }
    if (d.waitReady) {
      d.waitReady();
      d.waitReady = null;
    }
  };
  proc.on('exit', tidy);
  proc.on('error', (err) => {
    logger.warn({ err, serial }, 'Dump daemon process crashed');
    tidy();
  });

  daemons.set(serial, d);

  const ready = await new Promise<boolean>((resolve) => {
    if (d.ready) return resolve(true);
    const timer = setTimeout(() => {
      d.waitReady = null;
      resolve(false);
    }, START_TIMEOUT_MS);
    d.waitReady = () => {
      clearTimeout(timer);
      resolve(true);
    };
  });

  if (!ready) {
    logger.warn({ serial }, 'Dump daemon did not report ready — falling back to the lazy dump');
    stopDaemon(serial);
    return false;
  }

  logger.info({ serial }, 'Dump daemon ready');
  return true;
}

/** Whether the daemon for the device is pushed and has reported ready. */
export function isDaemonRunning(serial: string): boolean {
  const d = daemons.get(serial);
  return !!d && d.ready;
}

/**
 * Returns the current tree or `null` (daemon inactive, busy, or timed out).
 *
 * Without `pkg` we dump the active window (the action log). With `pkg` the
 * daemon targets the given foreground app's window — the audit then takes what's
 * on top, not a background window holding focus. The package name passes through
 * `adb shell`, so we strip everything but package-id characters to keep anything
 * from breaking the protocol frame.
 */
export async function daemonDumpTree(
  serial: string,
  pkg?: string
): Promise<string | null> {
  const d = daemons.get(serial);
  if (!d || !d.ready || d.pending) return null;

  const target = (pkg ?? '').replace(/[^A-Za-z0-9_.]/g, '');
  const command = target ? `DUMP ${target}\n` : 'DUMP\n';

  return new Promise<string | null>((resolve) => {
    d.xml = '';
    const timer = setTimeout(() => {
      if (d.pending) {
        d.pending = null;
        resolve(null);
      }
    }, DUMP_TIMEOUT_MS);
    d.pending = { resolve, timer };
    try {
      d.proc.stdin?.write(command);
    } catch {
      clearTimeout(timer);
      d.pending = null;
      resolve(null);
    }
  });
}

export function stopDaemon(serial: string): void {
  kept.delete(serial);
  const d = daemons.get(serial);
  if (!d) return;
  daemons.delete(serial);
  try {
    d.proc.stdin?.write('QUIT\n');
  } catch {
    // the process may already be gone
  }
  try {
    d.proc.kill();
  } catch {
    // as above
  }
}
