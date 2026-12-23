import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readUiTree, lazyDumpCommand, UiTreeUnavailable, type UiTreeDeps } from '../src/android/ui-tree.js';

const TREE = '<?xml version="1.0"?><hierarchy rotation="0"><node text="OK"/></hierarchy>';
const EMPTY = "<?xml version='1.0' encoding='UTF-8'?><hierarchy rotation=\"0\"></hierarchy>";

function deps(over: Partial<UiTreeDeps> & { answers?: (string | null)[] }) {
  const calls: (string | undefined)[] = [];
  let lazyCalls = 0;
  const answers = [...(over.answers ?? [])];
  const d: UiTreeDeps = {
    daemonRunning: () => true,
    daemonDump: async (pkg) => {
      calls.push(pkg);
      return answers.length ? answers.shift()! : null;
    },
    lazyDump: async () => {
      lazyCalls++;
      return TREE;
    },
    sleep: async () => undefined,
    ...over,
  };
  return { d, calls, lazy: () => lazyCalls };
}

/** "UI tree dump" next to the action log: one UiAutomation connection per phone. */
describe('UI tree read', () => {
  it('with the daemon running (action log) asks the daemon, not uiautomator', async () => {
    const { d, calls, lazy } = deps({ answers: [TREE] });
    expect(await readUiTree(d, 'com.app')).toBe(TREE);
    expect(calls).toEqual(['com.app']);
    expect(lazy()).toBe(0);
  });

  it('waits for the daemon to finish the log dump instead of opening a second connection', async () => {
    const { d, calls, lazy } = deps({ answers: [null, null, TREE] });
    expect(await readUiTree(d, null)).toBe(TREE);
    expect(calls).toHaveLength(3);
    expect(lazy()).toBe(0);
  });

  it('daemon still busy - a clear error, not an empty or stale dump', async () => {
    const { d, lazy } = deps({ answers: [] });
    await expect(readUiTree(d, null)).rejects.toBeInstanceOf(UiTreeUnavailable);
    expect(lazy()).toBe(0);
  });

  it('no app window (e.g. a system dialog) - takes the active window', async () => {
    const { d, calls } = deps({ answers: [EMPTY, TREE] });
    expect(await readUiTree(d, 'com.app')).toBe(TREE);
    expect(calls).toEqual(['com.app', undefined]);
  });

  it('a truly empty screen returns an empty hierarchy', async () => {
    const { d } = deps({ answers: [EMPTY, EMPTY] });
    expect(await readUiTree(d, 'com.app')).toBe(EMPTY);
  });

  it('daemon died mid-read - falls back to uiautomator', async () => {
    let running = true;
    const { d, lazy } = deps({
      daemonRunning: () => running,
      daemonDump: async () => {
        running = false;
        return null;
      },
    });
    expect(await readUiTree(d, null)).toBe(TREE);
    expect(lazy()).toBe(1);
  });

  it('without the daemon uses uiautomator; a failed dump is an error', async () => {
    const ok = deps({ daemonRunning: () => false });
    expect(await readUiTree(ok.d, null)).toBe(TREE);
    const failed = deps({ daemonRunning: () => false, lazyDump: async () => '' });
    await expect(readUiTree(failed.d, null)).rejects.toBeInstanceOf(UiTreeUnavailable);
  });

  it('a failed uiautomator does not return the file from the previous dump', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'uitree-'));
    const file = path.join(dir, 'a11y.xml');
    writeFileSync(file, '<hierarchy>stary ekran</hierarchy>');
    // `uiautomator` doesn't exist here, exactly like a dump refused by a busy connection.
    const out = execFileSync('/bin/sh', ['-c', lazyDumpCommand(file)], { encoding: 'utf8' });
    expect(out).toBe('');
    expect(existsSync(file)).toBe(false);
  });
});
