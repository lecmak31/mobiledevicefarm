import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { gunzipSync } from 'node:zlib';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  __testing,
  startLogcatCapture,
  stopLogcatCapture,
  pruneArtifacts,
  artifactsDir,
} from '../src/android/logcat-capture.js';

/**
 * Logcat capture.
 *
 * We replace `adb` with a script on PATH - we test our own stream handling
 * (compression, line counting, file closing), not ADB's behavior.
 *
 * The key property: after it ends, the file must decompress. We used to finish
 * without waiting for the stream to close and the gzip would be cut mid-block -
 * the size looked reasonable but the content was lost.
 */
describe('Logcat capture', () => {
  /**
   * Waits for data from the mock instead of sleeping a fixed number of
   * milliseconds - a fixed `sleep` was sometimes too short on the first run and
   * the test could fail for no reason.
   */
  async function waitForLine(sessionId: string, count: number) {
    for (let i = 0; i < 100; i++) {
      if ((__testing.active.get(sessionId)?.lineCount ?? 0) >= count) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`Mock adb did not return ${count} lines in the allotted time`);
  }

  let tmp: string;
  let realPath: string | undefined;

  beforeEach(async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mdf-logcat-test-'));
    process.env.ARTIFACTS_DIR = path.join(tmp, 'artifacts');

    const bin = path.join(tmp, 'bin');
    await fsp.mkdir(bin, { recursive: true });
    // Mock adb: prints a few lines and waits to be killed - exactly how
    // `adb logcat` behaves during a session.
    await fsp.writeFile(
      path.join(bin, 'adb'),
      '#!/bin/sh\nprintf "linia pierwsza\\nlinia druga\\nlinia trzecia\\n"\nsleep 30\n',
      { mode: 0o755 }
    );
    realPath = process.env.PATH;
    process.env.PATH = `${bin}:${realPath}`;
  });

  afterEach(async () => {
    if (realPath) process.env.PATH = realPath;
    delete process.env.ARTIFACTS_DIR;
    await fsp.rm(tmp, { recursive: true, force: true });
  });

  it('writes a log that decompresses', async () => {
    const handle = await startLogcatCapture('SERIAL1', 'sesja-1');
    expect(handle).not.toBeNull();

    await waitForLine('sesja-1', 3);
    const result = await stopLogcatCapture('sesja-1');

    expect(result).not.toBeNull();
    expect(result!.sizeBytes).toBeGreaterThan(0);
    expect(result!.lineCount).toBe(3);
    expect(result!.truncated).toBe(false);

    const text = gunzipSync(fs.readFileSync(result!.filePath)).toString();
    expect(text).toContain('linia pierwsza');
    expect(text).toContain('linia trzecia');
  });

  it('returns null for an unknown session', async () => {
    // The server asks to stop even when the capture never started (the provider
    // may have restarted in the meantime).
    expect(await stopLogcatCapture('nie-ma-takiej')).toBeNull();
  });

  it('restarting the same session does not create a second capture', async () => {
    const a = await startLogcatCapture('SERIAL1', 'sesja-2');
    const b = await startLogcatCapture('SERIAL1', 'sesja-2');
    expect(b).toBe(a);
    await stopLogcatCapture('sesja-2');
  });

  it('stops the adb process when finished', async () => {
    // Without this every session would leave a hanging logcat process.
    await startLogcatCapture('SERIAL1', 'sesja-3');
    await waitForLine('sesja-3', 3);
    await stopLogcatCapture('sesja-3');

    const second = await startLogcatCapture('SERIAL1', 'sesja-4');
    expect(second!.sessionId).toBe('sesja-4');
    await stopLogcatCapture('sesja-4');
  });

  it('a new capture closes the previous one for the same device', async () => {
    // One device has one session at a time. Two parallel captures are always a
    // leftover, and each holds an `adb logcat` process and grows on disk -
    // after a few sessions a dozen were left hanging.
    await startLogcatCapture('SERIAL1', 'stara-sesja');
    await waitForLine('stara-sesja', 3);

    await startLogcatCapture('SERIAL1', 'nowa-sesja');

    expect(__testing.active.has('stara-sesja')).toBe(false);
    expect(__testing.active.has('nowa-sesja')).toBe(true);

    await stopLogcatCapture('nowa-sesja');
  });

  it('leaves a capture from another device alone', async () => {
    await startLogcatCapture('SERIAL1', 'sesja-A');
    await startLogcatCapture('SERIAL2', 'sesja-B');

    expect(__testing.active.has('sesja-A')).toBe(true);
    expect(__testing.active.has('sesja-B')).toBe(true);

    await stopLogcatCapture('sesja-A');
    await stopLogcatCapture('sesja-B');
  });

  it('deletes files older than the retention period', async () => {
    const dir = artifactsDir();
    await fsp.mkdir(dir, { recursive: true });

    const old = path.join(dir, 'logcat-stary.log.gz');
    const fresh = path.join(dir, 'logcat-nowy.log.gz');
    await fsp.writeFile(old, 'x');
    await fsp.writeFile(fresh, 'x');

    const longAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    await fsp.utimes(old, longAgo, longAgo);

    expect(await pruneArtifacts(14)).toBe(1);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });

  it('does not crash when the artifacts directory is missing', async () => {
    process.env.ARTIFACTS_DIR = path.join(tmp, 'nie-ma-takiego');
    expect(await pruneArtifacts(14)).toBe(0);
  });

  /**
   * A late chunk from the adb buffer.
   *
   * `proc.kill()` doesn't take effect immediately - data buffered by the OS can
   * arrive after the gzip is closed. Writing to a closed stream emits an error,
   * and an unhandled "error" event takes down the ENTIRE provider process along
   * with every phone. This is how the farm went down in production.
   */
  it('does not crash the provider when adb sends data after close', async () => {
    await startLogcatCapture('SERIAL-LATE', 'sesja-spozniona');
    await waitForLine('sesja-spozniona', 3);

    const state = __testing.active.get('sesja-spozniona')!;
    const stdout = state.proc.stdout!;
    const gzip = state.gzip;

    const errors: unknown[] = [];
    gzip.on('error', (e) => errors.push(e));

    // We hit the window between `gzip.end()` and the file closing - outside it
    // the write passes without echo and the failure doesn't reproduce.
    const closing = stopLogcatCapture('sesja-spozniona');
    expect(() =>
      stdout.emit('data', Buffer.from('spozniona linia po zamknieciu\n'))
    ).not.toThrow();
    await closing;
    await new Promise((r) => setTimeout(r, 100));

    expect(errors, 'write after stream close').toEqual([]);
  });

});
