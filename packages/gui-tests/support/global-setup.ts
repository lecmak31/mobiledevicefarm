import { rmSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { FullConfig } from '@playwright/test';
import { PKG, runDb, spawnHeartbeat } from './db-cli.js';

export const AUTH_DIR = path.join(PKG, '.auth');

/**
 * Seeds e2e-gui-* accounts and E2E-GUI-* fake devices, mints storage states,
 * and keeps the fake devices "online" for the duration of the run. The returned
 * function is Playwright's global teardown.
 */
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL ?? 'http://localhost:28000';

  // Fail fast with a readable reason instead of 80 confusing test failures.
  const health = await fetch(new URL('/api/v1/public/info', baseURL), { signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (!health?.ok) {
    throw new Error(`UI/API not reachable at ${baseURL} (GET /api/v1/public/info). Start the farm and the Vite dev server first.`);
  }

  const runId = randomBytes(3).toString('hex');
  process.stdout.write(runDb(['setup', runId, AUTH_DIR, baseURL]));
  const heartbeat = spawnHeartbeat();

  return async () => {
    heartbeat.kill('SIGTERM');
    try {
      process.stdout.write(runDb(['teardown']));
    } finally {
      rmSync(AUTH_DIR, { recursive: true, force: true });
    }
  };
}
