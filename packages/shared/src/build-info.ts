import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

/**
 * What is actually running.
 *
 * The farm has ONE version number — server, provider and UI deploy together, so
 * separate numbers would always be equal and only multiply places to forget.
 * The reader lives in the shared package for the same reason: two copies of this
 * logic would sooner or later start answering differently, and then comparing
 * versions across machines loses its meaning.
 *
 * The commit hash is written by `ops/stamp-build-info.mjs` at build time, since a
 * finished artifact has no git repository.
 */

export interface BuildInfo {
  version: string;
  /** Commit hash, or `dev` when run from source without a repository. */
  commit: string;
  /** When the artifact was built; `null` in development mode. */
  builtAt: string | null;
}

export function readBuildInfo(moduleDir: string): BuildInfo {
  try {
    const content = readFileSync(path.join(moduleDir, 'build-info.json'), 'utf8');
    return JSON.parse(content) as BuildInfo;
  } catch {
    // A missing stamp means "run from source" — then we ask git on the spot,
    // because there it actually exists.
  }

  let version = '0.0.0';
  try {
    const pkg = readFileSync(path.join(moduleDir, '..', 'package.json'), 'utf8');
    version = JSON.parse(pkg).version ?? version;
  } catch {
    // A missing package.json is no reason for the service not to start.
  }

  let commit = 'dev';
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: moduleDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    // Artifact without a repository — stays `dev`.
  }

  return { version, commit, builtAt: null };
}
