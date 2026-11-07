import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// `pnpm test` at the root runs every package's `test` through turbo. This suite
// needs a live farm and a browser, so under turbo it steps aside — run it with
// `pnpm test:gui` instead (same reasoning as @mdf/e2e).
if (process.env.TURBO_HASH) {
  console.log('@mdf/gui-tests needs a running farm and Chrome — run `pnpm test:gui`. Skipping under turbo.');
  process.exit(0);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(here, 'node_modules', '.bin', 'playwright');
const child = spawn(bin, ['test', ...process.argv.slice(2)], { cwd: here, stdio: 'inherit' });
// Hard ceiling above Playwright's own globalTimeout, so a wedged browser can't hang CI.
const killer = setTimeout(() => {
  console.error('gui-tests: hard timeout (30 min) — killing Playwright');
  child.kill('SIGTERM');
}, 30 * 60_000);
child.on('exit', (code, signal) => {
  clearTimeout(killer);
  process.exit(code ?? (signal ? 1 : 0));
});
