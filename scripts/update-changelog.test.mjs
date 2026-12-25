import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { bulletsOf, noteFiles, notesOfSection, releaseSection } from './update-changelog.mjs';

const REPO = resolve(fileURLToPath(new URL('..', import.meta.url)));

describe('update-changelog: a note file', () => {
  it('keeps every bullet, joins a wrapped one and takes a plain paragraph', () => {
    assert.deepEqual(
      bulletsOf('# Short\n\n- One line.\n- A line that\n  goes on.\n\nNo dash,\ntwo lines.\n'),
      ['One line.', 'A line that goes on.', 'No dash, two lines.']
    );
  });

  it('keeps a line that starts with an issue number', () => {
    assert.deepEqual(bulletsOf('- Kept: #12 and\n#44 too.\n- #918 starts it.\n\n#7 alone.\n'), [
      'Kept: #12 and #44 too.',
      '#918 starts it.',
      '#7 alone.',
    ]);
  });

  it('says something, in this repository', () => {
    for (const file of noteFiles(REPO)) {
      assert.ok(bulletsOf(readFileSync(file, 'utf8')).length, `${file} has no text`);
    }
  });
});

describe('update-changelog: a release', () => {
  const root = mkdtempSync(join(tmpdir(), 'changelog-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  // A git hook's own repository must not be the one these commands write to.
  const env = { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV };
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: root,
      env,
    });
  const commit = message => git('commit', '-q', '--allow-empty', '-m', message);
  const run = (...args) =>
    spawnSync(process.execPath, [join(root, 'scripts', 'update-changelog.mjs'), ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
    });
  const changelog = () => readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const note = (name, text) => writeFileSync(join(root, 'changelog.d', name), text);
  const OLD = '## [v1.0.0] - 2026-01-01\n\n- the first\n';

  it('writes the notes first, then the commits, and deletes the note files', () => {
    mkdirSync(join(root, 'scripts'));
    mkdirSync(join(root, 'changelog.d'));
    cpSync(join(REPO, 'scripts', 'update-changelog.mjs'), join(root, 'scripts', 'update-changelog.mjs'));
    writeFileSync(join(root, 'CHANGELOG.md'), `# Changelog\n\n## [Unreleased]\n\n${OLD}`);
    git('init', '-q', '-b', 'main');
    commit('before the last release');
    commit('Release v1.0.0');
    commit('fix(short): keep words');
    commit('test: more rows');
    note('README.md', '- not a note\n');
    note('b.md', '- Shot: second.\n');
    note('a.md', '- Short: words\n  are kept.\n');

    const before = changelog();
    const preview = run('1.1.0', '--preview');
    assert.match(preview.stdout, /^## \[v1\.1\.0\] - \d{4}-\d\d-\d\d\n\n- Short: words are kept\.\n/);
    assert.equal(changelog(), before);
    assert.ok(existsSync(join(root, 'changelog.d', 'a.md')));

    assert.equal(run('1.1.0').status, 0);
    assert.equal(
      changelog().replace(/\d{4}-\d\d-\d\d/, 'DAY'),
      '# Changelog\n\n## [Unreleased]\n\n## [v1.1.0] - DAY\n\n- Short: words are kept.\n- Shot: second.\n\n' +
        `### Commits\n\n- test: more rows\n- fix(short): keep words\n\n${OLD}`
    );
    assert.deepEqual(noteFiles(root), []);
    assert.ok(existsSync(join(root, 'changelog.d', 'README.md')));
  });

  it('prints the notes of a written section for the GitHub Release', () => {
    assert.equal(run('1.1.0', '--notes').stdout, '- Short: words are kept.\n- Shot: second.\n');
    assert.equal(run('1.0.0', '--notes').stdout, '', 'commits only');
    assert.equal(run('9.9.9', '--notes').stdout, '', 'no such section');
    assert.equal(notesOfSection(changelog(), '1.1'), '', 'not a longer version by its start');
  });

  it('gives the notes also when the section has no commits', () => {
    const section = releaseSection('2.0.0', '2026-01-02', ['Only a note.'], []);
    assert.equal(notesOfSection(`# Changelog\n\n${section}\n${OLD}`, '2.0.0'), '- Only a note.');
  });

  it('lists the commits alone when nobody left a note, as before', () => {
    commit('Release v1.1.0');
    commit('ci: faster');
    assert.equal(run('1.1.1').status, 0);
    assert.match(changelog(), /## \[v1\.1\.1\] - [\d-]+\n\n- ci: faster\n\n## \[v1\.1\.0\]/);
  });

  it('refuses a version it has already written, and leaves the notes', () => {
    note('c.md', '- Cut: third.\n');
    const before = changelog();
    const again = run('1.1.1');
    assert.equal(again.status, 1);
    assert.match(again.stderr, /already has a section/);
    assert.equal(changelog(), before);
    assert.equal(noteFiles(root).length, 1);
  });

  it('keeps bullets written under Unreleased', () => {
    commit('Release v1.1.1');
    writeFileSync(
      join(root, 'CHANGELOG.md'),
      changelog().replace('## [Unreleased]\n', '## [Unreleased]\n\n- By hand.\n')
    );
    assert.equal(run('1.2.0').status, 0);
    assert.match(changelog(), /## \[Unreleased\]\n\n## \[v1\.2\.0\] - [\d-]+\n\n- By hand\.\n- Cut: third\.\n/);
  });

  it('takes signs a shell or a replacement would read as they are', () => {
    commit('Release v1.2.0');
    const odd = 'Costs $5, $& and $1, 100 %s, "quoted" and `$(touch made)`.';
    note('d.md', `- ${odd}\n`);
    assert.equal(run('1.3.0').status, 0);
    assert.ok(changelog().includes(`\n- ${odd}\n`));
    assert.equal(run('1.3.0', '--notes').stdout, `- ${odd}\n`);
    assert.ok(!existsSync(join(root, 'made')));
  });
});
