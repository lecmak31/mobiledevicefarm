import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { createGzip } from 'node:zlib';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import pino from 'pino';
import { createDetector, feedChunk, collectRecords, writeCrashArtifact, type Detector } from './crash-detect.js';

const logger = pino({ level: process.env.NODE_ENV === 'production' ? 'info' : 'debug' });

/**
 * Capturing logcat for the duration of a session.
 *
 * Logcat has no past: if a tester sees a bug and only then starts capturing,
 * they lose exactly what led up to it. So we capture for the whole session, not
 * on demand — compressed it costs ~2 GB a month across ten devices, next to
 * nothing.
 *
 * We write through gzip on the fly, not at the end: an hour-long log is a dozen
 * megabytes of raw text, with no reason to hold it in memory or on disk in full.
 */

/** Hard per-session limit — a looping app can flood the disk in minutes. */
const MAX_BYTES = 200 * 1024 * 1024;

export interface CaptureHandle {
  sessionId: string;
  serial: string;
  filePath: string;
  startedAt: number;
}

export interface CaptureResult {
  filePath: string;
  sizeBytes: number;
  lineCount: number;
  truncated: boolean;
  /** Crashes (crash/ANR) caught in this session's log — saved separately as an artifact. */
  crashCount: number;
  crashBytes: number;
}

const active = new Map<string, {
  handle: CaptureHandle;
  proc: ChildProcess;
  gzip: ReturnType<typeof createGzip>;
  out: fs.WriteStream;
  lineCount: number;
  rawBytes: number;
  truncated: boolean;
  /** Capture closed — late chunks from the adb buffer are discarded. */
  closed: boolean;
  /** Crash detector fed by the same logcat stream. */
  detector: Detector;
}>();

/** Directory for artifacts; overridable, since /tmp can be wiped on restart. */
export function artifactsDir(): string {
  return process.env.ARTIFACTS_DIR ?? path.join(os.tmpdir(), 'mdf-artifacts');
}

/**
 * Ends a capture left over from this device's previous session.
 *
 * One device has one session at a time, so two parallel captures from the same
 * phone are always a leftover — from a session closed some other way or from a
 * server restart that lost the session link. Each such capture holds an
 * `adb logcat` process and grows on disk without end.
 */
async function stopStaleCaptures(serial: string): Promise<void> {
  for (const [sessionId, state] of active) {
    if (state.handle.serial !== serial) continue;
    logger.warn(
      { serial, sessionId },
      'A logcat capture from a previous session was still running — closing it'
    );
    await stopLogcatCapture(sessionId);
  }
}

/**
 * Removes `adb logcat` processes orphaned by an abrupt provider exit.
 *
 * A child process doesn't die with a parent killed by SIGKILL: it stays,
 * reading the log and appending to a file no one will collect. After a few
 * restarts on one phone, a dozen can be left hanging at once.
 *
 * The match pattern is narrowed to our own invocation and to the specific
 * device, so it doesn't touch other processes on a shared host.
 */
export function killOrphanedCaptures(serial: string): number {
  try {
    const out = execSync(
      `ps -eo pid,command | grep "adb -s ${serial} logcat -T 1" | grep -v grep || true`,
      { encoding: 'utf-8' }
    );
    const pids = out
      .split('\n')
      .map((l) => l.trim().split(/\s+/)[0])
      .filter((p) => /^\d+$/.test(p));

    for (const pid of pids) {
      try {
        process.kill(Number(pid), 'SIGTERM');
      } catch {
        // It already disappeared on its own.
      }
    }
    if (pids.length > 0) {
      logger.warn({ serial, count: pids.length }, 'Removed orphaned logcat captures');
    }
    return pids.length;
  } catch {
    return 0;
  }
}

export async function startLogcatCapture(
  serial: string,
  sessionId: string
): Promise<CaptureHandle | null> {
  if (active.has(sessionId)) return active.get(sessionId)!.handle;
  await stopStaleCaptures(serial);

  const dir = artifactsDir();
  await fsp.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `logcat-${sessionId}.log.gz`);

  // -T 1 starts from the current moment instead of dumping the whole device
  // buffer: a session should carry its own log, not someone else's from an
  // hour ago.
  const proc = spawn('adb', ['-s', serial, 'logcat', '-T', '1'], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });

  const gzip = createGzip();
  const out = fs.createWriteStream(filePath);
  gzip.pipe(out);

  /**
   * Last safety net.
   *
   * An unhandled "error" event on the stream takes down the ENTIRE provider
   * process — along with every connected phone. A broken log for one session
   * has no business stopping the farm, so we log the error and carry on.
   */
  gzip.on('error', (err) => {
    logger.error({ err, serial, sessionId }, 'Logcat stream error');
  });
  out.on('error', (err) => {
    logger.error({ err, serial, sessionId }, 'Logcat file write error');
  });

  const state = {
    handle: { sessionId, serial, filePath, startedAt: Date.now() },
    proc,
    gzip,
    out,
    lineCount: 0,
    rawBytes: 0,
    truncated: false,
    /**
     * Capture closed.
     *
     * `proc.kill()` doesn't take effect immediately: a chunk buffered by the OS
     * can arrive after `gzip.end()`, and writing to a closing stream emits an
     * error. We set the flag before closing, so late data is simply discarded.
     */
    closed: false,
    detector: createDetector(),
  };

  proc.stdout?.on('data', (chunk: Buffer) => {
    if (state.truncated || state.closed || gzip.writableEnded) return;

    state.rawBytes += chunk.length;
    for (const byte of chunk) if (byte === 0x0a) state.lineCount++;

    if (state.rawBytes > MAX_BYTES) {
      state.truncated = true;
      gzip.write('\n--- truncated: log size limit exceeded ---\n');
      logger.warn({ serial, sessionId }, 'Logcat exceeded the limit — capture aborted');
      proc.kill();
      return;
    }
    gzip.write(chunk);
    // Crash/ANR detection "along the way" — a cheap regex per line; an error
    // here must not take down the log capture, so we swallow it.
    try { feedChunk(state.detector, chunk); } catch { /* the detector must not take down logcat */ }
  });

  proc.on('error', (err) => {
    logger.error({ err, serial }, 'Failed to start logcat');
  });

  active.set(sessionId, state);
  logger.info({ serial, sessionId }, 'Started logcat capture');
  return state.handle;
}

/**
 * Ends the capture and closes the file.
 *
 * We wait for the gzip stream to close — without it the file sometimes gets cut
 * mid-block and won't decompress, even though its size looks reasonable.
 */
export async function stopLogcatCapture(
  sessionId: string
): Promise<CaptureResult | null> {
  const state = active.get(sessionId);
  if (!state) return null;
  active.delete(sessionId);

  // Order matters: first cut off the data inflow, only then close the stream.
  state.closed = true;
  state.proc.stdout?.removeAllListeners('data');
  state.proc.kill();

  await new Promise<void>((resolve) => {
    state.out.on('close', () => resolve());
    state.out.on('error', () => resolve());
    state.gzip.end();
  });

  let sizeBytes = 0;
  try {
    sizeBytes = (await fsp.stat(state.handle.filePath)).size;
  } catch {
    return null;
  }

  // Crashes from this session → a separate artifact (best-effort; an error doesn't spoil the log).
  let crashCount = 0;
  let crashBytes = 0;
  try {
    const records = collectRecords(state.detector);
    const w = await writeCrashArtifact(sessionId, records);
    crashCount = w.count;
    crashBytes = w.sizeBytes;
  } catch (err) {
    logger.warn({ err, sessionId }, 'Failed to write the crash artifact');
  }

  logger.info(
    { sessionId, sizeBytes, lines: state.lineCount, crashCount },
    'Finished logcat capture'
  );

  return {
    filePath: state.handle.filePath,
    sizeBytes,
    lineCount: state.lineCount,
    truncated: state.truncated,
    crashCount,
    crashBytes,
  };
}

/** Deletes files older than `days`. Without it the disk fills up, just slower. */
export async function pruneArtifacts(days: number): Promise<number> {
  const dir = artifactsDir();
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  let removed = 0;

  let entries: string[];
  try {
    entries = await fsp.readdir(dir);
  } catch {
    return 0;
  }

  for (const name of entries) {
    const full = path.join(dir, name);
    try {
      const stat = await fsp.stat(full);
      if (stat.mtimeMs < cutoff) {
        await fsp.unlink(full);
        removed++;
      }
    } catch {
      // The file disappeared meanwhile or is in use — we'll try next time.
    }
  }
  return removed;
}

export const __testing = { MAX_BYTES, active };
