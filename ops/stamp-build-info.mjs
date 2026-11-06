#!/usr/bin/env node
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

/**
 * Version stamp in the built artifact.
 *
 * Run from the package directory (`cwd`), after `tsc`. The finished artifact
 * lands on a machine without a git repo, so the commit hash must be recorded in
 * it at build time — otherwise neither `/healthz` nor the version comparison
 * between server and provider has any way to know what's running.
 */
const ROOT = process.cwd();
const { version, name } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

let commit = 'unknown';
try {
  commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
  const dirty = execFileSync('git', ['status', '--porcelain'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
  // An artifact built from uncommitted changes matches no commit — better to say
  // so outright than report a hash that holds something else.
  if (dirty) commit += '-dirty';
} catch {
  // Building outside a repo (e.g. from a source tarball) — stays `unknown`.
}

const info = { version, commit, builtAt: new Date().toISOString() };
mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
writeFileSync(path.join(ROOT, 'dist', 'build-info.json'), JSON.stringify(info, null, 2));
console.log(`build-info ${name}: ${info.version} (${info.commit})`);
