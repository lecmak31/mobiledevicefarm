import { defineConfig } from '@playwright/test';

/**
 * GUI suite against a RUNNING farm — by default the Vite dev UI on 28000, which
 * proxies /api to the server on 28001. Nothing here starts or stops services.
 *
 * One worker on purpose: every spec shares one live database, fake devices hold
 * real sessions, and the admin specs change farm-wide state.
 */
const baseURL = process.env.GUI_BASE_URL ?? 'http://localhost:28000';
const hardware = process.env.GUI_HARDWARE === '1';

export default defineConfig({
  testDir: './tests',
  globalSetup: './support/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  globalTimeout: 25 * 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  // Real-hardware specs never run by accident.
  grepInvert: hardware ? undefined : /@hardware/,
  use: {
    baseURL,
    channel: 'chrome',
    locale: 'en-US',
    viewport: { width: 1600, height: 1000 },
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chrome' }],
});
