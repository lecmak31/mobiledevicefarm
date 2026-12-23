import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { entryOf, unreleasedProblem, withDraft, stamped } from './changelog.mjs';

const OPS = import.meta.dirname;
const LOG = `# Changelog

Intro.

## v0.5.2 - 2026-11-07

Fixes.

- one

## v0.5.1 - 2026-11-07

- two
`;

test('version entry without its heading or neighbouring entries', () => {
  assert.equal(entryOf(LOG, '0.5.2'), 'Fixes.\n\n- one');
  assert.equal(entryOf(LOG, 'v0.5.1'), '- two');
  assert.equal(entryOf(LOG, '0.5.20'), null);
});

test('draft goes above the newest entry and blocks the release until someone rewrites it', () => {
  const draft = withDraft(LOG, ['fix: coś']);
  assert.ok(draft.indexOf('## Unreleased') < draft.indexOf('## v0.5.2'));
  assert.ok(draft.startsWith('# Changelog\n\nIntro.'));
  assert.equal(unreleasedProblem(LOG), 'missing');
  assert.equal(unreleasedProblem(draft), 'draft');
  assert.equal(unreleasedProblem(LOG.replace('## v0.5.2', '## Unreleased\n\n<!-- x -->\n\n## v0.5.2')), 'empty');
  const written = LOG.replace('## v0.5.2', '## Unreleased\n\n- New button.\n\n## v0.5.2');
  assert.equal(unreleasedProblem(written), null);
  assert.match(stamped(written, '0.5.3', '2026-11-08'), /## v0\.5\.3 - 2026-11-08\n\n- New button\./);
});

test('every tag has a CHANGELOG entry', () => {
  const changelog = readFileSync(path.join(OPS, '..', 'CHANGELOG.md'), 'utf8');
  const tags = execFileSync('git', ['tag', '--list', 'v*'], { cwd: OPS, encoding: 'utf8' }).split('\n').filter(Boolean);
  for (const tag of tags) assert.ok(entryOf(changelog, tag), `${tag} has no CHANGELOG entry`);
});

test('release.sh: refuses to release without an entry; with one, the tag carries the release notes', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'mdf-release-'));
  // Its own identity: a CI runner has no global git user, and `git tag -a` needs one.
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, ...ident } });
  mkdirSync(path.join(repo, 'ops'));
  mkdirSync(path.join(repo, 'packages/a'), { recursive: true });
  for (const f of ['release.sh', 'changelog.mjs']) copyFileSync(path.join(OPS, f), path.join(repo, 'ops', f));
  writeFileSync(path.join(repo, 'package.json'), '{ "version": "1.0.0" }\n');
  writeFileSync(path.join(repo, 'packages/a/package.json'), '{ "version": "1.0.0" }\n');
  writeFileSync(path.join(repo, 'CHANGELOG.md'), '# Changelog\n\n## v1.0.0 - 2026-01-01\n\n- start\n');
  git('init', '-q');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  git('tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'fix: button works');

  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const release = () => spawnSync('bash', ['ops/release.sh', 'patch'], { cwd: repo, encoding: 'utf8', env });

  const first = release();
  assert.notEqual(first.status, 0);
  assert.equal(git('tag', '--list', 'v1.0.1'), '');
  assert.match(readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'), /## Unreleased[\s\S]*- fix: button works/);

  writeFileSync(
    path.join(repo, 'CHANGELOG.md'),
    '# Changelog\n\n## Unreleased\n\n**Fixed**\n\n- The button works again.\n\n## v1.0.0 - 2026-01-01\n\n- start\n'
  );
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'docs: changelog');
  const second = release();
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.equal(
    git('tag', '-l', '--format=%(contents)', 'v1.0.1').trim(),
    'MobileDeviceFarm v1.0.1\n\n**Fixed**\n\n- The button works again.'
  );
  assert.match(readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'), /## v1\.0\.1 - \d{4}-\d\d-\d\d\n\n\*\*Fixed/);
  assert.match(readFileSync(path.join(repo, 'packages/a/package.json'), 'utf8'), /"1\.0\.1"/);
});
