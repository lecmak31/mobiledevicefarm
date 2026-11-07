import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { FullConfig } from '@playwright/test';
import { PKG, runDb, spawnHeartbeat } from './db-cli.js';

export const AUTH_DIR = path.join(PKG, '.auth');
/**
 * Farm settings as they were before the run. Outside .auth on purpose: if a run
 * dies before its teardown, the next run finds this file and restores from it
 * instead of snapshotting the already-changed settings.
 */
export const SETTINGS_SNAPSHOT = path.join(PKG, '.settings-snapshot.json');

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

  if (existsSync(SETTINGS_SNAPSHOT)) {
    console.warn(`gui-tests: ${SETTINGS_SNAPSHOT} left by a run that never tore down — restoring farm settings from it`);
    process.stdout.write(runDb(['settings-restore', SETTINGS_SNAPSHOT]));
    rmSync(SETTINGS_SNAPSHOT);
  }
  process.stdout.write(runDb(['settings-snapshot', SETTINGS_SNAPSHOT]));

  const runId = randomBytes(3).toString('hex');
  process.stdout.write(runDb(['setup', runId, AUTH_DIR, baseURL]));
  const heartbeat = spawnHeartbeat();

  return async () => {
    heartbeat.kill('SIGTERM');
    let restoreError: unknown = null;
    try {
      // Settings first: once no app_settings row points at the suite's admin,
      // teardown may delete that account instead of only deactivating it.
      process.stdout.write(runDb(['settings-restore', SETTINGS_SNAPSHOT]));
      rmSync(SETTINGS_SNAPSHOT); // kept on failure, so the next run restores from it
    } catch (e) {
      restoreError = e;
    }
    try {
      process.stdout.write(runDb(['teardown']));
    } finally {
      rmSync(AUTH_DIR, { recursive: true, force: true });
    }
    if (restoreError) throw new Error(`farm settings NOT restored — snapshot kept in ${SETTINGS_SNAPSHOT}: ${String(restoreError)}`);
  };
}
