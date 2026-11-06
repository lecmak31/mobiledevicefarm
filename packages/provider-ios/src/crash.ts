import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createGzip, gunzipSync } from 'node:zlib';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { artifactsDir } from './recording.js';

/**
 * iOS crash reports via go-ios — counterpart of Android's crash/ANR capture, but
 * from a different source: the phone holds the crash reports and `ios crash`
 * lists/copies them. Model: on acquire we take a SNAPSHOT of the names (baseline),
 * on release we list again and take what was ADDED — i.e. the crashes from this
 * session. New reports are copied and concatenated into a `crash-<sessionId>.jsonl.gz`
 * artifact, served and pruned by the same pipeline as the action log.
 *
 * Note: the exact `ios crash cp` syntax can be sensitive to the go-ios version and
 * needs a phone to verify — copying is best-effort (we swallow errors, the session
 * is released either way). Listing (baseline/diff) is the reliable core.
 */

const exec = promisify(execFile);
const GOIOS_ENV = { ...process.env, ENABLE_GO_IOS_AGENT: 'user' };
const MAX_DETAIL = 50 * 1024; // cap large .ips so the artifact doesn't bloat

/** List of crash report names on the phone (go-ios logs to stderr, result on stdout). */
export async function listReports(udid: string): Promise<string[]> {
  try {
    const { stdout } = await exec('ios', ['crash', 'ls', '--udid', udid], {
      env: GOIOS_ENV, timeout: 15000, maxBuffer: 8 * 1024 * 1024,
    });
    const t = stdout.trim();
    if (!t) return [];
    // Some versions return a JSON array, others one name per line.
    try {
      const j = JSON.parse(t);
      if (Array.isArray(j)) return j.map(String).filter(Boolean);
    } catch { /* non-JSON → lines */ }
    return t.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('{'));
  } catch {
    return [];
  }
}

interface CrashRecord { type: 'ios'; name: string; detail: string }

function recordingFilePath(sessionId: string): string {
  return path.join(artifactsDir(), `crash-${sessionId}.jsonl.gz`);
}

/**
 * Copies reports added since the baseline and writes the artifact. Returns the
 * count and size (0 = we write nothing — as with an empty log).
 */
export async function collectCrashes(udid: string, sessionId: string, baseline: string[]): Promise<{ crashCount: number; crashBytes: number }> {
  const now = await listReports(udid);
  const known = new Set(baseline);
  const fresh = now.filter((n) => !known.has(n));
  if (fresh.length === 0) return { crashCount: 0, crashBytes: 0 };

  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mdf-ios-crash-'));
  const records: CrashRecord[] = [];
  try {
    for (const name of fresh) {
      const target = path.join(tmp, name.replace(/[^\w.-]/g, '_'));
      try {
        await exec('ios', ['crash', 'cp', name, target, '--udid', udid], { env: GOIOS_ENV, timeout: 15000 });
        const detail = await fsp.readFile(target, 'utf8').catch(() => '');
        records.push({ type: 'ios', name, detail: detail.slice(0, MAX_DETAIL) });
      } catch {
        // Failed to copy this report — at least record that it existed.
        records.push({ type: 'ios', name, detail: '(nie udało się pobrać treści raportu)' });
      }
    }
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }

  await fsp.mkdir(artifactsDir(), { recursive: true });
  const filePath = recordingFilePath(sessionId);
  await new Promise<void>((resolve, reject) => {
    const gzip = createGzip();
    const out = fs.createWriteStream(filePath);
    gzip.pipe(out);
    out.on('close', () => resolve());
    out.on('error', reject);
    gzip.on('error', reject);
    for (const r of records) gzip.write(JSON.stringify(r) + '\n');
    gzip.end();
  });
  const crashBytes = (await fsp.stat(filePath)).size;
  return { crashCount: records.length, crashBytes };
}

/** Serves DECOMPRESSED NDJSON (gzip confused browsers — like the action log). */
export function readArtifact(sessionId: string): Buffer | null {
  try {
    return gunzipSync(fs.readFileSync(recordingFilePath(sessionId)));
  } catch {
    return null;
  }
}
