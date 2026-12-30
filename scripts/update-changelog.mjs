#!/usr/bin/env node
/**
 * Prepends a new CHANGELOG.md section for the release being cut.
 *
 * The section starts with the notes the pull requests left: the files in changelog.d/ (see its
 * README) and any bullets under ## [Unreleased]. The commits since the last release follow under
 * "### Commits". Without notes the section is the commits alone, as it always was. The note files
 * are deleted, so the next release starts empty.
 *
 * Run by .github/workflows/release.yml's "Cut version on main" step, after
 * `npm version` has bumped package.json but before that bump is committed,
 * so the new CHANGELOG.md section lands in the same "Release vX.Y.Z" commit.
 *
 * Usage (versions without the "v" prefix, e.g. 1.5.0):
 *   node scripts/update-changelog.mjs <version>            write the section, delete the notes
 *   node scripts/update-changelog.mjs <version> --preview  print the section, change nothing
 *   node scripts/update-changelog.mjs <version> --notes    print the notes of a written section
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const UNRELEASED = '## [Unreleased]';
const COMMITS = '### Commits';

/** One line per bullet. A wrapped bullet is joined; a paragraph without a dash is a bullet too. */
export function bulletsOf(text) {
  const bullets = [];
  let open = false;
  for (const line of text.split('\n')) {
    const words = line.trim();
    if (!words || /^#{1,6}\s/.test(words)) {
      open = false;
    } else if (/^[-*] /.test(words)) {
      bullets.push(words.slice(2).trim());
      open = true;
    } else if (open) {
      bullets[bullets.length - 1] += ` ${words}`;
    } else {
      bullets.push(words);
      open = true;
    }
  }
  return bullets;
}

/** The note files of changelog.d/, by name. */
export function noteFiles(root) {
  const dir = join(root, 'changelog.d');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(name => name.endsWith('.md') && name !== 'README.md')
    .sort()
    .map(name => join(dir, name));
}

const list = bullets => bullets.map(bullet => `- ${bullet}`).join('\n');

export function releaseSection(version, date, notes, commits) {
  const parts = [`## [v${version}] - ${date}`];
  // The heading ends the notes, also when no commit follows (notesOfSection).
  if (notes.length) parts.push(list(notes), COMMITS);
  if (commits.length) parts.push(list(commits));
  return `${parts.join('\n\n')}\n`;
}

/** The parts of CHANGELOG.md around the text under ## [Unreleased]. */
export function splitChangelog(changelog) {
  const at = changelog.indexOf(UNRELEASED);
  if (at === -1) throw new Error(`could not find "${UNRELEASED}" heading in CHANGELOG.md.`);
  const from = at + UNRELEASED.length;
  const next = changelog.indexOf('\n## [', from);
  return {
    head: changelog.slice(0, from),
    unreleased: changelog.slice(from, next === -1 ? undefined : next),
    tail: next === -1 ? '' : changelog.slice(next + 1),
  };
}

/** What the pull requests noted for a written section; '' when it lists commits only. */
export function notesOfSection(changelog, version) {
  const at = changelog.indexOf(`## [v${version}]`);
  if (at === -1) return '';
  const next = changelog.indexOf('\n## [', at + 1);
  const section = changelog.slice(at, next === -1 ? undefined : next);
  const commits = section.indexOf(`\n${COMMITS}\n`);
  if (commits === -1) return '';
  return section.slice(section.indexOf('\n'), commits).trim();
}

function commitsSinceRelease(root) {
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const previous = git(['log', '--grep=^Release v[0-9]', '-E', '--format=%H', '-1']);
  return git(['log', previous ? `${previous}..HEAD` : 'HEAD', '--no-merges', '--format=%s'])
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !/^Release v[0-9]/.test(line));
}

function main() {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const [version, mode] = process.argv.slice(2);
  if (!version || version.startsWith('-') || (mode && !['--preview', '--notes'].includes(mode))) {
    throw new Error('usage: node scripts/update-changelog.mjs <version> [--preview | --notes]');
  }
  const path = join(root, 'CHANGELOG.md');
  const changelog = readFileSync(path, 'utf8');
  if (mode === '--notes') {
    const notes = notesOfSection(changelog, version);
    if (notes) console.log(notes);
    return;
  }

  const { head, unreleased, tail } = splitChangelog(changelog);
  if (changelog.includes(`## [v${version}]`)) {
    throw new Error(`CHANGELOG.md already has a section for v${version}.`);
  }
  const files = noteFiles(root);
  const notes = [
    ...bulletsOf(unreleased),
    ...files.flatMap(file => bulletsOf(readFileSync(file, 'utf8'))),
  ];
  const commits = commitsSinceRelease(root);
  if (!notes.length && !commits.length) {
    console.log('update-changelog: no notes and no new commits: CHANGELOG.md stays as it is.');
    return;
  }
  const section = releaseSection(version, new Date().toISOString().slice(0, 10), notes, commits);
  if (mode === '--preview') {
    console.log(section);
    return;
  }
  writeFileSync(path, `${head}\n\n${section}${tail ? `\n${tail}` : ''}`);
  for (const file of files) rmSync(file);
  console.log(
    `update-changelog: added v${version}: ${notes.length} notes, ${commits.length} commits.`
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`update-changelog: ${error.message}`);
    process.exit(1);
  }
}
