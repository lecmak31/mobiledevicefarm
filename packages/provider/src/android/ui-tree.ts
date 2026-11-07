/**
 * Reading the UI tree for the "UI tree dump" and the accessibility audit.
 *
 * Android allows ONE UiAutomation connection at a time. With the action log on,
 * the uidump daemon holds it, so a parallel `uiautomator dump` failed silently and
 * the screen showed an empty (or a previous, stale) tree. While the daemon runs we
 * ask only the daemon — waiting out its in-flight dump instead of opening a
 * second connection — and the lazy dump is the path for when there is no daemon.
 */

export interface UiTreeDeps {
  daemonRunning: () => boolean;
  /** `null` = the daemon is busy with another dump, timed out, or is gone. */
  daemonDump: (pkg?: string) => Promise<string | null>;
  /** `uiautomator dump` output; empty when it failed. */
  lazyDump: () => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
}

export class UiTreeUnavailable extends Error {
  readonly code = 'ui_tree_unavailable';
}

const BUSY_RETRIES = 10;
const BUSY_WAIT_MS = 150;

/** The file is removed first: a failed dump must not hand back the previous screen. */
export function lazyDumpCommand(file: string): string {
  return `rm -f ${file}; uiautomator dump ${file} >/dev/null 2>&1; cat ${file} 2>/dev/null || true`;
}

const hasNodes = (xml: string) => xml.includes('<node');

export async function readUiTree(deps: UiTreeDeps, pkg: string | null): Promise<string> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  if (deps.daemonRunning()) {
    let empty: string | null = null;
    for (let attempt = 0; attempt < BUSY_RETRIES && deps.daemonRunning(); attempt++) {
      const xml = await deps.daemonDump(pkg ?? undefined);
      if (xml != null && hasNodes(xml)) return xml;
      if (xml != null) {
        // The package's window wasn't found (e.g. a system dialog on top) — the
        // active window is still a truthful answer.
        const active = pkg ? await deps.daemonDump() : null;
        if (active != null && hasNodes(active)) return active;
        empty = active ?? xml;
        break;
      }
      await sleep(BUSY_WAIT_MS);
    }
    if (empty != null) return empty;
    // A lazy dump next to a live daemon cannot connect — don't pretend it might.
    if (deps.daemonRunning()) throw new UiTreeUnavailable('The UI tree reader is busy');
  }

  const xml = await deps.lazyDump();
  if (!xml.includes('<hierarchy')) throw new UiTreeUnavailable('uiautomator dump returned nothing');
  return xml;
}
