import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { entryOf, unreleasedProblem, withDraft, stamped } from './changelog.mjs';

const OPS = import.meta.dirname;
const LOG = `# Rejestr zmian

Intro.

## v0.5.2 — 2026-11-07

Poprawki.

- jedna

## v0.5.1 — 2026-11-07

- druga
`;

test('wpis wersji bez nagłówka i bez sąsiadów', () => {
  assert.equal(entryOf(LOG, '0.5.2'), 'Poprawki.\n\n- jedna');
  assert.equal(entryOf(LOG, 'v0.5.1'), '- druga');
  assert.equal(entryOf(LOG, '0.5.20'), null);
});

test('szkic trafia nad najnowszy wpis i blokuje wydanie, dopóki ktoś go nie przepisze', () => {
  const draft = withDraft(LOG, ['fix: coś']);
  assert.ok(draft.indexOf('## Nieopublikowane') < draft.indexOf('## v0.5.2'));
  assert.ok(draft.startsWith('# Rejestr zmian\n\nIntro.'));
  assert.equal(unreleasedProblem(LOG), 'missing');
  assert.equal(unreleasedProblem(draft), 'draft');
  assert.equal(unreleasedProblem(LOG.replace('## v0.5.2', '## Nieopublikowane\n\n<!-- x -->\n\n## v0.5.2')), 'empty');
  const written = LOG.replace('## v0.5.2', '## Nieopublikowane\n\n- Nowy przycisk.\n\n## v0.5.2');
  assert.equal(unreleasedProblem(written), null);
  assert.match(stamped(written, '0.5.3', '2026-11-08'), /## v0\.5\.3 — 2026-11-08\n\n- Nowy przycisk\./);
});

test('każdy tag ma opis w CHANGELOG.md', () => {
  const changelog = readFileSync(path.join(OPS, '..', 'CHANGELOG.md'), 'utf8');
  const tags = execFileSync('git', ['tag', '--list', 'v*'], { cwd: OPS, encoding: 'utf8' }).split('\n').filter(Boolean);
  for (const tag of tags) assert.ok(entryOf(changelog, tag), `${tag} has no CHANGELOG entry`);
});

test('release.sh: bez opisu nie wydaje, z opisem — tag niesie opis zmian', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'mdf-release-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  mkdirSync(path.join(repo, 'ops'));
  mkdirSync(path.join(repo, 'packages/a'), { recursive: true });
  for (const f of ['release.sh', 'changelog.mjs']) copyFileSync(path.join(OPS, f), path.join(repo, 'ops', f));
  writeFileSync(path.join(repo, 'package.json'), '{ "version": "1.0.0" }\n');
  writeFileSync(path.join(repo, 'packages/a/package.json'), '{ "version": "1.0.0" }\n');
  writeFileSync(path.join(repo, 'CHANGELOG.md'), '# Rejestr zmian\n\n## v1.0.0 — 2026-01-01\n\n- start\n');
  git('init', '-q');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  git('tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'fix: przycisk działa');

  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const release = () => spawnSync('bash', ['ops/release.sh', 'patch'], { cwd: repo, encoding: 'utf8', env });

  const first = release();
  assert.notEqual(first.status, 0);
  assert.equal(git('tag', '--list', 'v1.0.1'), '');
  assert.match(readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'), /## Nieopublikowane[\s\S]*- fix: przycisk działa/);

  writeFileSync(
    path.join(repo, 'CHANGELOG.md'),
    '# Rejestr zmian\n\n## Nieopublikowane\n\n**Naprawione**\n\n- Przycisk znów działa.\n\n## v1.0.0 — 2026-01-01\n\n- start\n'
  );
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'docs: changelog');
  const second = release();
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.equal(
    git('tag', '-l', '--format=%(contents)', 'v1.0.1').trim(),
    'MobileDeviceFarm v1.0.1\n\n**Naprawione**\n\n- Przycisk znów działa.'
  );
  assert.match(readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'), /## v1\.0\.1 — \d{4}-\d\d-\d\d\n\n\*\*Naprawione/);
  assert.match(readFileSync(path.join(repo, 'packages/a/package.json'), 'utf8'), /"1\.0\.1"/);
});
