import { createGzip, gunzipSync } from 'node:zlib';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { artifactsDir } from './logcat-capture.js';

/**
 * Detecting app crashes in the session's logcat stream.
 *
 * Logcat runs through the whole session anyway (see `logcat-capture.ts`), so we
 * catch crashes/ANRs "along the way" — no second process, no root. We look for
 * two signatures Android prints on every JVM crash and on a hang:
 *   - `FATAL EXCEPTION` (tag AndroidRuntime) → an uncaught Java exception,
 *   - `ANR in <process>` (tag ActivityManager) → Application Not Responding.
 * After a hit we collect the next few dozen lines as the trace (stack / reason).
 * Native crashes (tombstone, SIGSEGV) are skipped in this version — rarer and
 * harder to assemble from the stream.
 *
 * The output is the session artifact `crash-<sessionId>.jsonl.gz` (NDJSON
 * records), served and pruned by the same pipeline as the action log.
 */

export interface CrashRecord {
  time: string;
  type: 'java' | 'anr' | 'native';
  process: string;
  summary: string;
  detail: string;
}

/** Hard limits — a looping app can crash hundreds of times a minute. */
const MAX_RECORDS = 50;
const MAX_TRACE_LINES = 80;

const FATAL = /\bFATAL EXCEPTION\b/;
const ANR = /\bANR in ([^\s(]+)/;
/** Native crash: tombstone header "*** ***" (tag DEBUG) or libc "Fatal signal". */
const NATIVE = /\*{3} \*{3}|\bFatal signal \d+ \(SIG/;
const PROCESS = /\bProcess:\s*([^\s,]+)/;
/** Process in a tombstone: "name: <proc>" or ">>> <package> <<<". */
const PROCESS_NATIVE = /\bname:\s*([^\s,]+)|>>>\s*([^\s<]+)\s*<<</;
/** threadtime: "MM-DD HH:MM:SS.mmm PID TID LEVEL TAG: msg" — we extract timeStr and tag. */
const LINE = /^(\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})\s+\d+\s+\d+\s+[A-Z]\s+([^:]+):/;

export interface Detector {
  records: CrashRecord[];
  rest: string; // unfinished line between chunks
  currentOne: { rec: CrashRecord; linesLeft: number } | null;
}

export function createDetector(): Detector {
  return { records: [], rest: '', currentOne: null };
}

function close(d: Detector): void {
  if (d.currentOne) { d.records.push(d.currentOne.rec); d.currentOne = null; }
}

function line(d: Detector, l: string): void {
  const dopas = l.match(LINE);
  const timeStr = dopas?.[1] ?? '';
  const content = dopas ? l.slice(dopas[0].length).trim() : l.trim();

  // A new crash takes priority — it closes the previous trace if one was open.
  if (FATAL.test(l)) {
    if (d.records.length >= MAX_RECORDS) { d.currentOne = null; return; }
    close(d);
    d.currentOne = {
      rec: { time: timeStr, type: 'java', process: '', summary: content || 'FATAL EXCEPTION', detail: l },
      linesLeft: MAX_TRACE_LINES,
    };
    return;
  }
  const anr = l.match(ANR);
  if (anr) {
    if (d.records.length >= MAX_RECORDS) { d.currentOne = null; return; }
    close(d);
    d.currentOne = {
      rec: { time: timeStr, type: 'anr', process: anr[1], summary: content || `ANR in ${anr[1]}`, detail: l },
      linesLeft: MAX_TRACE_LINES,
    };
    return;
  }
  // A native crash prints BOTH lines (libc "Fatal signal" + the DEBUG "*** ***"
  // block); once we're collecting a native one, the second trigger is just
  // appended (below), not split off.
  if (NATIVE.test(l) && !(d.currentOne && d.currentOne.rec.type === 'native')) {
    if (d.records.length >= MAX_RECORDS) { d.currentOne = null; return; }
    close(d);
    d.currentOne = {
      rec: { time: timeStr, type: 'native', process: '', summary: content || 'native crash', detail: l },
      linesLeft: MAX_TRACE_LINES,
    };
    return;
  }

  if (!d.currentOne) return;
  // Pick up the process: "Process: <pkg>" (Java) or "name:"/">>> <pkg> <<<" (tombstone).
  if (!d.currentOne.rec.process) {
    const p = l.match(PROCESS) ?? l.match(PROCESS_NATIVE);
    if (p) d.currentOne.rec.process = p[1] ?? p[2] ?? '';
  }
  d.currentOne.rec.detail += '\n' + l;
  if (--d.currentOne.linesLeft <= 0) close(d);
}

/** Feeds the detector a raw logcat chunk (splits into lines, keeps the remainder). */
export function feedChunk(d: Detector, chunk: Buffer): void {
  const text = d.rest + chunk.toString('utf8');
  const parts = text.split('\n');
  d.rest = parts.pop() ?? ''; // the last one may be unfinished
  for (const l of parts) if (l) line(d, l);
}

/** Closes any trace still open and returns the collected records. */
export function collectRecords(d: Detector): CrashRecord[] {
  if (d.rest) { line(d, d.rest); d.rest = ''; }
  close(d);
  return d.records;
}

function filePath(sessionId: string): string {
  return path.join(artifactsDir(), `crash-${sessionId}.jsonl.gz`);
}

/** Writes records as gzipped NDJSON; returns the size and count (0 = we write nothing). */
export async function writeCrashArtifact(sessionId: string, records: CrashRecord[]): Promise<{ sizeBytes: number; count: number }> {
  if (records.length === 0) return { sizeBytes: 0, count: 0 };
  await fsp.mkdir(artifactsDir(), { recursive: true });
  const path = filePath(sessionId);
  await new Promise<void>((resolve, reject) => {
    const gzip = createGzip();
    const out = fs.createWriteStream(path);
    gzip.pipe(out);
    out.on('close', () => resolve());
    out.on('error', reject);
    gzip.on('error', reject);
    for (const r of records) gzip.write(JSON.stringify(r) + '\n');
    gzip.end();
  });
  const sizeBytes = (await fsp.stat(path)).size;
  return { sizeBytes, count: records.length };
}

/** Serves DECOMPRESSED NDJSON (gzip confused browsers — as with the action log). */
export function readCrashArtifact(sessionId: string): Buffer | null {
  try {
    return gunzipSync(fs.readFileSync(filePath(sessionId)));
  } catch {
    return null;
  }
}

export const __testing = { createDetector, feedChunk, collectRecords, MAX_RECORDS, MAX_TRACE_LINES };
