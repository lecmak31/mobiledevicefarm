import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // The bare block port belongs to what opens in the browser;
    // the API sits one above (28001), docs two above (28002).
    port: 28000,
    // Without this, vite silently moves to the next free port when 28000 is
    // taken, and the address stops being predictable.
    strictPort: true,
    proxy: {
      '/api': 'http://localhost:28001',
      '/healthz': 'http://localhost:28001',
      '/readyz': 'http://localhost:28001',
      '/metrics': 'http://localhost:28001',
      '/ws': {
        target: 'ws://localhost:28001',
        ws: true,
      },
    },
  },
});
