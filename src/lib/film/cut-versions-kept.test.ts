/**
 * Issue #763: a saved Cut version goes only when the person deletes it. Before, the 13th save
 * dropped the oldest, a used name replaced the version that had it, and both were marked deleted,
 * so every other device dropped them too.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withMergedSettingsRecords, withMergedToolRecords } from '../storage/tool-record-merge';
import type { CutPackageManifest } from './cut-package';
import { packageImportVersions } from './cut-package';
import {
  CUT_VERSION_NAME_MAX,
  deleteCutVersionPatch,
  nextCutVersionName,
  saveCutVersionsPatch,
  type CutToolCache,
  type CutVersion,
} from './cut-room';

type Saved = Pick<CutToolCache, 'versions' | 'removedVersionAt'>;

const version = (id: string, name: string, savedAt: number): CutVersion => ({ id, name, savedAt });
const save = (cache: Saved, ...next: CutVersion[]): Saved => ({
  ...cache,
  ...saveCutVersionsPatch(cache, next),
});
const names = (cache: Saved) => (cache.versions ?? []).map(entry => entry.name);
const ids = (cache: Saved) => (cache.versions ?? []).map(entry => entry.id).sort();
/** `count` versions with the default names, saved one after another. */
const filled = (count: number, prefix = 'v'): Saved => {
  let cache: Saved = {};
  for (let i = 1; i <= count; i += 1)
    cache = save(cache, version(`${prefix}${i}`, `Version ${i}`, i));
  return cache;
};
const merge = (a: Saved, b: Saved): Saved =>
  withMergedToolRecords({ cut: a }, { cut: b }).cut as Saved;

describe('saved Cut versions are all kept (#763)', () => {
  it('keeps the first when a 13th is saved, also on the server and after a reload', () => {
    const thirteen = filled(13);
    assert.equal(thirteen.versions?.length, 13);
    assert.ok(thirteen.versions?.some(entry => entry.id === 'v1'));
    assert.equal(thirteen.removedVersionAt, undefined);
    // Pushed over the server's 12, then read back as JSON (a reload).
    const server = withMergedSettingsRecords(
      { tools: { cut: thirteen } },
      { tools: { cut: filled(12) } }
    );
    const reloaded = (JSON.parse(JSON.stringify(server)) as { tools: { cut: Saved } }).tools.cut;
    assert.deepEqual(ids(reloaded), ids(thirteen));
  });

  it('a reel made with 12 saved adds two and drops none', () => {
    const made = save(
      filled(12),
      version('f', 'Full cut', 100),
      version('r', 'Reel · 30 s', 101)
    );
    assert.equal(made.versions?.length, 14);
    assert.equal(made.removedVersionAt, undefined);
  });

  it('two devices with 12 each merge to 24, and the next save keeps them on both', () => {
    const desk = filled(12, 'desk');
    const phone = filled(12, 'phone');
    const merged = merge(desk, phone);
    assert.equal(merged.versions?.length, 24);
    const saved = save(merged, version('new', nextCutVersionName(merged.versions), 50));
    assert.equal(saved.versions?.length, 25);
    assert.equal(saved.removedVersionAt, undefined);
    assert.deepEqual(ids(merge(phone, saved)), ids(saved));
    assert.deepEqual(ids(merge(saved, desk)), ids(saved));
  });

  it('a deleted version stays deleted on every device, also after more saves', () => {
    const phone = filled(13);
    const desk = { ...phone, ...deleteCutVersionPatch(phone, 'v2', 200) };
    assert.deepEqual(desk.removedVersionAt, { v2: 200 });
    const later = save(desk, version('new', 'Long cut', 300));
    // The save leaves the delete marks alone.
    assert.deepEqual(later.removedVersionAt, { v2: 200 });
    for (const merged of [merge(later, phone), merge(phone, later)]) {
      assert.equal(merged.versions?.length, 13);
      assert.ok(!merged.versions?.some(entry => entry.id === 'v2'));
      assert.deepEqual(merged.removedVersionAt, { v2: 200 });
    }
  });
});

describe('a used version name gets a number (#763)', () => {
  it('the default name after a delete is one nobody has', () => {
    const three = filled(3);
    const two = { ...three, ...deleteCutVersionPatch(three, 'v1', 10) };
    assert.equal(nextCutVersionName(two.versions), 'Version 4');
    assert.equal(nextCutVersionName(undefined), 'Version 1');
    const saved = save(two, version('new', nextCutVersionName(two.versions), 20));
    assert.deepEqual(names(saved), ['Version 4', 'Version 3', 'Version 2']);
    assert.deepEqual(saved.removedVersionAt, { v1: 10 });
  });

  // The names each saver gives: typed or default, a reel's or trailer's two, an import's.
  for (const name of [
    'Long cut',
    'Version 3',
    'Full cut',
    'Reel · 30 s',
    'Trailer · 60 s',
    'Imported · Rooftop',
  ]) {
    it(`“${name}” saved three times is three versions`, () => {
      let cache: Saved = {};
      for (let i = 1; i <= 3; i += 1) cache = save(cache, version(`v${i}`, name, i));
      assert.deepEqual(names(cache), [`${name} 3`, `${name} 2`, name]);
      assert.equal(cache.removedVersionAt, undefined);
    });
  }

  it('keeps the number inside the 60 characters', () => {
    const long = 'x'.repeat(80);
    let cache: Saved = {};
    for (let i = 1; i <= 11; i += 1) cache = save(cache, version(`v${i}`, long, i));
    assert.equal(new Set(names(cache)).size, 11);
    assert.ok(names(cache).every(name => name.length === CUT_VERSION_NAME_MAX));
    assert.ok(names(cache)[0]!.endsWith('x 11'));
  });
});

describe('importing a Cut package keeps every version in it (#763)', () => {
  const manifest = {
    name: `${'A film with a very long name indeed '.repeat(2)}`.slice(0, 59),
  } as CutPackageManifest;
  const cut = {
    versions: ['Long', 'Short', 'Festival'].map((name, i) => version(`p${i}`, name, i + 1)),
  };

  it('long names, the same package twice, beside a full list', () => {
    let cache = filled(12);
    for (const now of [1000, 2000]) {
      const imported = packageImportVersions(manifest, cut, now);
      assert.equal(imported.length, 4);
      // The cut itself is saved last, so it is the newest in the list.
      assert.match(imported.at(-1)!.name, /^Imported · /);
      cache = save(cache, ...imported);
      assert.equal(cache.versions?.[0]?.id, imported.at(-1)!.id);
    }
    assert.equal(cache.versions?.length, 12 + 4 + 4);
    assert.equal(new Set(names(cache)).size, 20, 'each can be told apart');
    assert.ok(names(cache).every(name => name.length <= CUT_VERSION_NAME_MAX));
    assert.equal(cache.removedVersionAt, undefined);
  });
});
