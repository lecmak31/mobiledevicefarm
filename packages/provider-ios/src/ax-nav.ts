import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

/**
 * Keyboard navigation over the phone's accessibility elements, through the
 * Accessibility Inspector service (native/ios-ax-nav). ~20–60 ms per step; a
 * VoiceOver gesture through WDA takes ~6 s. Its own focus, not VoiceOver's
 * (notes/en/ios-preview-cmio.md).
 */

export const AX_NAV_BIN = fileURLToPath(new URL('../native/ios-ax-nav/ios-ax-nav', import.meta.url));
export const AX_ACTIONS = ['next', 'prev', 'first', 'last', 'activate', 'off'] as const;
export type AxAction = (typeof AX_ACTIONS)[number];
export interface AxReply { ok: boolean; description?: string; label?: string; identifier?: string; error?: string }

/** The element in focus per phone — Enter taps it through WDA. */
const focused = new Map<string, { label?: string; identifier?: string }>();
export function focusedElement(udid: string) {
  return focused.get(udid);
}

/** WDA predicate for the focused element: identifier first, else the visible label. */
export function activationPredicate(el: { label?: string; identifier?: string } | undefined): string | null {
  const q = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  if (el?.identifier) return `name == ${q(el.identifier)} AND visible == 1`;
  if (el?.label) return `label == ${q(el.label)} AND visible == 1`;
  return null;
}

const REPLY_TIMEOUT_MS = 8000;

interface Nav {
  proc: ChildProcess;
  waiting: ((r: AxReply) => void)[];
  chain: Promise<unknown>;
}

const navs = new Map<string, Nav>();

export function axNavAvailable(): boolean {
  return fs.existsSync(AX_NAV_BIN);
}

function start(udid: string, env: NodeJS.ProcessEnv): Nav {
  const proc = spawn(AX_NAV_BIN, [udid], { stdio: ['pipe', 'pipe', 'ignore'], env });
  const nav: Nav = { proc, waiting: [], chain: Promise.resolve() };
  readline.createInterface({ input: proc.stdout! }).on('line', (line) => {
    let r: AxReply;
    try { r = JSON.parse(line) as AxReply; } catch { return; }
    nav.waiting.shift()?.(r);
  });
  const gone = () => {
    if (navs.get(udid) === nav) navs.delete(udid);
    for (const w of nav.waiting.splice(0)) w({ ok: false, error: 'navigator exited' });
  };
  proc.on('exit', gone);
  proc.on('error', gone);
  navs.set(udid, nav);
  return nav;
}

/** One command at a time per phone (the helper keeps the current element). */
export function axNav(udid: string, action: AxAction, env: NodeJS.ProcessEnv = process.env): Promise<AxReply> {
  if (!axNavAvailable()) return Promise.resolve({ ok: false, error: 'navigator not built' });
  const nav = navs.get(udid) ?? start(udid, env);
  const run = () =>
    new Promise<AxReply>((resolve) => {
      const timer = setTimeout(() => {
        // A stuck helper is replaced on the next command.
        nav.proc.kill();
        resolve({ ok: false, error: 'timeout' });
      }, REPLY_TIMEOUT_MS);
      nav.waiting.push((r) => { clearTimeout(timer); resolve(r); });
      nav.proc.stdin!.write(action + '\n');
    });
  const result = nav.chain.then(run, run).then((r) => {
    if (r.ok && action !== 'activate') focused.set(udid, { label: r.label, identifier: r.identifier });
    return r;
  });
  nav.chain = result;
  return result;
}

export function stopAxNav(udid: string): void {
  focused.delete(udid);
  const nav = navs.get(udid);
  if (!nav) return;
  navs.delete(udid);
  try { nav.proc.stdin!.write('off\n'); nav.proc.stdin!.end(); } catch { /* already gone */ }
  setTimeout(() => nav.proc.kill(), 1000).unref();
}
