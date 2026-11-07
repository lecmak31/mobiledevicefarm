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
describe('Odczyt drzewa UI', () => {
  it('przy działającym demonie (dziennik akcji) pyta demona, nie uiautomator', async () => {
    const { d, calls, lazy } = deps({ answers: [TREE] });
    expect(await readUiTree(d, 'com.app')).toBe(TREE);
    expect(calls).toEqual(['com.app']);
    expect(lazy()).toBe(0);
  });

  it('czeka, aż demon skończy zrzut dla dziennika, zamiast otwierać drugie połączenie', async () => {
    const { d, calls, lazy } = deps({ answers: [null, null, TREE] });
    expect(await readUiTree(d, null)).toBe(TREE);
    expect(calls).toHaveLength(3);
    expect(lazy()).toBe(0);
  });

  it('demon wciąż zajęty — czytelny błąd, nie pusty ani stary zrzut', async () => {
    const { d, lazy } = deps({ answers: [] });
    await expect(readUiTree(d, null)).rejects.toBeInstanceOf(UiTreeUnavailable);
    expect(lazy()).toBe(0);
  });

  it('brak okna aplikacji (np. dialog systemowy) — bierze aktywne okno', async () => {
    const { d, calls } = deps({ answers: [EMPTY, TREE] });
    expect(await readUiTree(d, 'com.app')).toBe(TREE);
    expect(calls).toEqual(['com.app', undefined]);
  });

  it('naprawdę pusty ekran zwraca pustą hierarchię', async () => {
    const { d } = deps({ answers: [EMPTY, EMPTY] });
    expect(await readUiTree(d, 'com.app')).toBe(EMPTY);
  });

  it('demon padł w trakcie — wraca do uiautomator', async () => {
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

  it('bez demona używa uiautomator; nieudany zrzut to błąd', async () => {
    const ok = deps({ daemonRunning: () => false });
    expect(await readUiTree(ok.d, null)).toBe(TREE);
    const failed = deps({ daemonRunning: () => false, lazyDump: async () => '' });
    await expect(readUiTree(failed.d, null)).rejects.toBeInstanceOf(UiTreeUnavailable);
  });

  it('nieudany uiautomator nie oddaje pliku z poprzedniego zrzutu', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'uitree-'));
    const file = path.join(dir, 'a11y.xml');
    writeFileSync(file, '<hierarchy>stary ekran</hierarchy>');
    // `uiautomator` doesn't exist here, exactly like a dump refused by a busy connection.
    const out = execFileSync('/bin/sh', ['-c', lazyDumpCommand(file)], { encoding: 'utf8' });
    expect(out).toBe('');
    expect(existsSync(file)).toBe(false);
  });
});
