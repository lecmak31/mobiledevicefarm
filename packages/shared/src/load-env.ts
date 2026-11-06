import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

/**
 * Loads configuration from the `.env` at the monorepo root.
 *
 * `dotenv.config()` alone looks for the file relative to process.cwd(), and both
 * services start from `packages/<name>/`. The root `.env` — the one modeled by
 * `.env.example` at the root — was therefore read by no one, and everything ran
 * on code defaults. Because the default DATABASE_URL happened to match reality,
 * nobody noticed.
 *
 * We find the root by looking for `pnpm-workspace.yaml` up the directory tree
 * rather than by a fixed number of levels: the same source then works both with
 * `tsx src/...` and from the compiled `dist/...`, regardless of file nesting.
 *
 * Order: the package `.env` first (if present), then the root. The first value
 * found wins, so a package can override a global setting.
 */
export function loadEnv(fromFileUrl: string): { loaded: string[] } {
  const startDir = path.dirname(fileURLToPath(fromFileUrl));
  const candidates: string[] = [];

  let dir = startDir;
  let packageEnv: string | null = null;
  let rootEnv: string | null = null;

  for (let i = 0; i < 10; i++) {
    if (!packageEnv && fs.existsSync(path.join(dir, 'package.json'))) {
      const candidate = path.join(dir, '.env');
      if (fs.existsSync(candidate)) packageEnv = candidate;
    }
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
      const candidate = path.join(dir, '.env');
      if (fs.existsSync(candidate)) rootEnv = candidate;
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  if (packageEnv) candidates.push(packageEnv);
  if (rootEnv && rootEnv !== packageEnv) candidates.push(rootEnv);

  if (candidates.length > 0) {
    dotenv.config({ path: candidates });
  }

  return { loaded: candidates };
}
