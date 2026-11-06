#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

/**
 * Changelog entry skeleton.
 *
 * The changelog is written by a human — a commit list describes WHAT was done,
 * while a reader updating the farm cares about WHAT TO EXPECT. But an empty
 * changelog after a release is worse than a raw list, so the script inserts it
 * as a starting point and leaves a clear marker that it must be rewritten.
 */
const version = process.argv[2];
if (!version) {
  console.error('Usage: changelog-skeleton.mjs <version>');
  process.exit(1);
}

let previous = '';
try {
  previous = execFileSync('git', ['describe', '--tags', '--abbrev=0'], {
    encoding: 'utf8',
  }).trim();
} catch {
  // First release — take the whole history.
}

const range = previous ? `${previous}..HEAD` : 'HEAD';
const subjects = execFileSync('git', ['log', '--no-merges', '--pretty=%s', range], {
  encoding: 'utf8',
})
  .split('\n')
  .map((t) => t.trim())
  .filter(Boolean)
  // Housekeeping entries tell the user nothing about how the farm behaves.
  .filter((t) => !/^(release|chore|docs|test|style):/.test(t));

const date = new Date().toISOString().slice(0, 10);
const entry = [
  `## v${version} — ${date}`,
  '',
  '<!-- DO PRZEPISANIA: poniżej surowe subjects commitów. Zamień je na opis',
  '     skutków dla kogoś, kto aktualizuje farmę, i usuń ten komentarz. -->',
  '',
  ...subjects.map((t) => `- ${t}`),
  '',
].join('\n');

const file = 'CHANGELOG.md';
if (!existsSync(file)) {
  writeFileSync(file, `# Rejestr zmian\n\n${entry}`);
} else {
  const content = readFileSync(file, 'utf8');
  const firstVersion = content.indexOf('\n## ');
  // Insert before the newest entry, not at the very top: the file header and the
  // format explanation stay in place.
  const position = firstVersion === -1 ? content.length : firstVersion + 1;
  writeFileSync(file, content.slice(0, position) + entry + '\n' + content.slice(position));
}

console.log(`  CHANGELOG.md: skeleton entry v${version} (${subjects.length} items) — REWRITE before pushing`);
