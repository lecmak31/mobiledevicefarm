import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * UI tests.
 *
 * Pure functions (calendar layout, tab visibility, audio scheduling) do not
 * need a browser, but screens do - hence jsdom and a shared setup file that
 * fills in what jsdom lacks but the app uses.
 *
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    globals: true,
  },
});
