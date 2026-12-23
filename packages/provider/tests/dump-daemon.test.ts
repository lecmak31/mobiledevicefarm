import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

/** A fake `adb shell app_process …`: the test decides when it reports ready. */
const procs = vi.hoisted(() => [] as { stdout: PassThrough; stdin: PassThrough; kill: () => void; emit: (e: string) => void }[]);
vi.mock('node:child_process', () => ({
  execFile: (_cmd: string, _args: string[], cb: (err: null, out: { stdout: string }) => void) => cb(null, { stdout: '' }),
  spawn: () => {
    const proc = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new PassThrough(), kill: () => proc.emit('exit') });
    procs.push(proc as never);
    return proc;
  },
}));
vi.mock('node:fs', async (orig) => ({ ...(await orig<typeof import('node:fs')>()), existsSync: () => true }));

const { startDaemon, stopDaemon, isDaemonRunning, daemonOwned, daemonKept } = await import('../src/recording/dump-daemon.js');

const ready = (i = procs.length - 1) => procs[i].stdout.write('---MDF-READY---\n');
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('UI tree daemon - startup and ownership', () => {
  beforeEach(() => {
    stopDaemon('S');
    procs.length = 0;
  });

  it('a second caller during startup waits for the same daemon to be ready', async () => {
    const forLog = startDaemon('S', { keep: true });
    await tick();
    expect(daemonOwned('S')).toBe(true);
    expect(isDaemonRunning('S')).toBe(false);

    let dumpGotIt: boolean | null = null;
    void startDaemon('S').then((v) => (dumpGotIt = v));
    await tick();
    expect(dumpGotIt).toBeNull(); // used to be `true` at once, for a daemon that couldn't answer yet

    ready();
    expect(await forLog).toBe(true);
    await tick();
    expect(dumpGotIt).toBe(true);
    expect(procs).toHaveLength(1);
  });

  it('a daemon kept by the action log is released only by stopDaemon', async () => {
    const started = startDaemon('S', { keep: true });
    await tick();
    ready();
    await started;
    expect(daemonKept('S')).toBe(true);
    stopDaemon('S');
    expect(daemonKept('S')).toBe(false);
    expect(daemonOwned('S')).toBe(false);
  });
});
