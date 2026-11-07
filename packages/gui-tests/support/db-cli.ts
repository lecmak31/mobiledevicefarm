import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * Runs scripts/db.ts under the server's tsx. cwd = packages/server so `--import
 * tsx` resolves there; drizzle and the server modules resolve from their own
 * paths. Every call has a hard timeout — a stuck DB must not hang the suite.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PKG = path.resolve(HERE, '..');
const SERVER = path.resolve(PKG, '../server');
const SCRIPT = path.join(PKG, 'scripts/db.ts');
const ENV = { ...process.env, TMPDIR: '/tmp' };

export function runDb(args: string[], timeoutMs = 100_000): string {
  return execFileSync(process.execPath, ['--import', 'tsx', SCRIPT, ...args], {
    cwd: SERVER,
    env: ENV,
    timeout: timeoutMs,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function dbExec(op: Record<string, string>): void {
  runDb(['exec', JSON.stringify(op)], 60_000);
}

export function spawnHeartbeat(): ChildProcess {
  const child = spawn(process.execPath, ['--import', 'tsx', SCRIPT, 'heartbeat'], {
    cwd: SERVER,
    env: ENV,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  child.unref();
  return child;
}
