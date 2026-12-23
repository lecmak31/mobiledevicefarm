#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

/**
 * CHANGELOG.md for releases.
 *
 *   draft            add a `## Unreleased` entry with the commit list since the last tag
 *   check            exit 1 unless that entry is written (exists, non-empty, no draft marker)
 *   stamp <version>  rename it to `## v<version> - <date>`
 *   notes <version>  print an entry's body (`unreleased` = the entry being written)
 *
 * The entry is written BEFORE the release, so the tag message and the GitHub
 * Release carry the description of changes — a tag made first and described
 * "in a follow-up commit" ended up saying only "MobileDeviceFarm v0.5.2". Entries are in English.
 */
export const UNRELEASED = 'Unreleased';
export const DRAFT_MARKER = 'REWRITE';

const HEADER = '# Changelog\n\n';

function headingIndex(lines, wanted) {
  return lines.findIndex((l) => {
    if (!l.startsWith('## ')) return false;
    const title = l.slice(3).trim();
    return title === wanted || title.startsWith(`${wanted} `);
  });
}

const titleFor = (version) => (version === 'unreleased' ? UNRELEASED : `v${version.replace(/^v/, '')}`);

/** Body of an entry without its heading; `null` when there is no such entry. */
export function entryOf(changelog, version) {
  const lines = changelog.split('\n');
  const start = headingIndex(lines, titleFor(version));
  if (start === -1) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end === -1) end = lines.length;
  return lines.slice(start + 1, end).join('\n').trim();
}

/** Why the unreleased entry can't be released yet, or `null` when it can. */
export function unreleasedProblem(changelog) {
  const entry = entryOf(changelog, 'unreleased');
  if (entry == null) return 'missing';
  if (entry.includes(DRAFT_MARKER)) return 'draft';
  if (!entry.replace(/<!--[\s\S]*?-->/g, '').trim()) return 'empty';
  return null;
}

/** Inserts an entry before the newest one, keeping the file's header in place. */
export function withDraft(changelog, subjects) {
  const entry = [
    `## ${UNRELEASED}`,
    '',
    `<!-- ${DRAFT_MARKER}: raw commit subjects below. Turn them into a description of`,
    '     the effects for someone updating the farm (in English), then delete this comment. -->',
    '',
    ...subjects.map((t) => `- ${t}`),
    '',
  ].join('\n');
  if (!changelog) return HEADER + entry;
  const first = changelog.indexOf('\n## ');
  const at = first === -1 ? changelog.length : first + 1;
  return changelog.slice(0, at) + entry + '\n' + changelog.slice(at);
}

export function stamped(changelog, version, date) {
  const lines = changelog.split('\n');
  const i = headingIndex(lines, UNRELEASED);
  if (i === -1) throw new Error(`no "## ${UNRELEASED}" entry`);
  lines[i] = `## v${version.replace(/^v/, '')} - ${date}`;
  return lines.join('\n');
}

function commitSubjects() {
  let previous = '';
  try {
    previous = execFileSync('git', ['describe', '--tags', '--abbrev=0'], { encoding: 'utf8' }).trim();
  } catch {
    // First release — the whole history.
  }
  return execFileSync('git', ['log', '--no-merges', '--pretty=%s', previous ? `${previous}..HEAD` : 'HEAD'], {
    encoding: 'utf8',
  })
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean)
    // Housekeeping tells the reader nothing about how the farm behaves.
    .filter((t) => !/^(release|chore|docs|test|style)(\(.*?\))?:/.test(t));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = path.resolve(import.meta.dirname, '..', 'CHANGELOG.md');
  const read = () => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  const [command, arg] = process.argv.slice(2);

  switch (command) {
    case 'draft': {
      const content = read();
      if (entryOf(content, 'unreleased') != null) {
        console.log(`  CHANGELOG.md already has a "## ${UNRELEASED}" entry`);
        break;
      }
      const subjects = commitSubjects();
      writeFileSync(file, withDraft(content, subjects));
      console.log(`  CHANGELOG.md: draft "## ${UNRELEASED}" (${subjects.length} commits) — rewrite it`);
      break;
    }
    case 'check': {
      const problem = unreleasedProblem(read());
      if (problem) {
        console.error(`CHANGELOG.md: the "## ${UNRELEASED}" entry is ${problem}`);
        process.exit(1);
      }
      break;
    }
    case 'stamp':
      if (!arg) throw new Error('stamp <version>');
      writeFileSync(file, stamped(read(), arg, new Date().toISOString().slice(0, 10)));
      break;
    case 'notes': {
      const entry = arg ? entryOf(read(), arg) : null;
      if (!entry) {
        console.error(`CHANGELOG.md has no entry for ${arg ?? '(no version given)'}`);
        process.exit(1);
      }
      console.log(entry);
      break;
    }
    default:
      console.error('Usage: changelog.mjs draft | check | stamp <version> | notes <version|unreleased>');
      process.exit(1);
  }
}
