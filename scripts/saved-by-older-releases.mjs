#!/usr/bin/env node
/**
 * Writes src/lib/__fixtures__/saved-by-older-releases.json (#736): made-up lists, saved with the
 * released code of every version, each different shape once with the first and the last release
 * that stored it. Run it for each new release (docs/releasing.md):
 *
 *   node scripts/saved-by-older-releases.mjs            every release, about 10 seconds each
 *   node scripts/saved-by-older-releases.mjs v4.71.0    only these, added to the file
 *
 * Each release's source goes into a folder of its own in the home folder, with this checkout's
 * packages, and is removed again. Nothing is installed or sent, and no app data is read.
 *
 * It names each list a release doesn't know: one from before the list existed, or a list whose key
 * has changed, which then needs its new key in save-as-release.mts. After any error the file is
 * left as it was.
 */
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const file = join(root, 'src/lib/__fixtures__/saved-by-older-releases.json');
const git = args => execFileSync('git', ['-C', root, ...args], { maxBuffer: 1 << 30 });
const releases = git(['tag', '--sort=creatordate'])
  .toString()
  .split('\n')
  .filter(tag => /^(v\d|Initial-Release$)/.test(tag));

/** The value without its times and made-up ids: two releases that differ only there agree. */
const shapeOf = value =>
  JSON.stringify(value)
    .replace(/\b17\d{11}\b/g, 'time')
    .replace(/00000000-0000-4000-8000-\d{12}/g, 'id')
    .replace(/00000000-[\d-]*/g, 'id')
    .replace(/\bmk\w{6}(-?\w{2,8})?\b/g, 'id');

const only = process.argv.slice(2);
const old = only.length ? JSON.parse(readFileSync(file, 'utf8')) : { savedAt: 0, keys: {} };
const keys = {};
const add = (key, stored, value) => {
  const values = (keys[key] ??= []);
  const shape = shapeOf(value);
  const same = values.find(entry => shapeOf(entry.value) === shape);
  const all = [...(same?.releases ?? []), ...stored].sort(
    (a, b) => releases.indexOf(a) - releases.indexOf(b)
  );
  const ends = all[0] === all.at(-1) ? [all[0]] : [all[0], all.at(-1)];
  if (same) same.releases = ends;
  else values.push({ releases: ends, value });
};
for (const [key, values] of Object.entries(old.keys)) {
  for (const { releases: stored, value } of values) add(key, stored, value);
}

let { savedAt } = old;
for (const release of only.length ? only : releases) {
  const tree = mkdtempSync(join(homedir(), '.castcut-release-'));
  try {
    const source = git(['archive', release, 'src', 'package.json', 'tsconfig.json']);
    execFileSync('tar', ['-x', '-C', tree], { input: source });
    symlinkSync(realpathSync(join(root, 'node_modules')), join(tree, 'node_modules'));
    cpSync(join(root, 'scripts/save-as-release.mts'), join(tree, 'save-as-release.mts'));
    const out = JSON.parse(
      execFileSync('node', ['--import', 'tsx', 'save-as-release.mts', tree], {
        cwd: tree,
        stdio: ['ignore', 'pipe', 'inherit'],
        maxBuffer: 1 << 28,
      }).toString()
    );
    savedAt = out.savedAt;
    for (const [key, { value, error }] of Object.entries(out.keys)) {
      if (error) {
        console.error(`${release}, ${key}: ${error}`);
        process.exitCode = 1;
      } else {
        add(key, [release], value);
      }
    }
    console.log(release);
    if (out.unnamed.length) console.log(`  doesn't name: ${out.unnamed.join(', ')}`);
  } finally {
    // The link first: only it, never the packages it points at.
    rmSync(join(tree, 'node_modules'), { force: true });
    rmSync(tree, { recursive: true, force: true });
  }
}
if (process.exitCode) console.error('Nothing written, because of the errors above.');
else {
  // Formatted as the repository is, so a new release changes only its own lines.
  const config = await resolveConfig(file);
  const text = JSON.stringify({ savedAt, keys }, null, 1);
  writeFileSync(file, await format(text, { ...config, parser: 'json' }));
}
