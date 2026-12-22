import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
// The scripts are plain .mjs outside the TypeScript project: loaded by path, typed here.
const SEED = '../../../scripts/upgrade-seed.mjs';
const CHECK = '../../../scripts/upgrade-check.mjs';
type Counts = Record<string, number>;
type Project = {
  extras: unknown;
  settings: { tools: { scene: { scripts: unknown[] } } };
  gallery: unknown[];
  deletedIds: unknown[];
  history: unknown[];
};
type Seed = {
  seedProject: (at: number) => Project;
  SEEDED_COUNTS: Counts;
  missingSeedCounts: (counts: Counts) => Array<{ key: string; seeded: number; read: number }>;
};
type Check = { countProduction: (data: Record<string, unknown>) => Counts };
let seed: Seed;
let countProduction: Check['countProduction'];
before(async () => {
  seed = (await import(SEED)) as Seed;
  ({ countProduction } = (await import(CHECK)) as Check);
});

describe('upgrade seed (#108)', () => {
  const counted = (project: Project) =>
    countProduction({
      settings: project.settings,
      gallery: project.gallery,
      extras: project.extras,
      history: project.history,
      deletedIds: project.deletedIds,
    });

  it('seeds exactly the counts it then expects to read back', () => {
    const counts = counted(seed.seedProject(1_800_000_000_000));
    for (const [key, value] of Object.entries(seed.SEEDED_COUNTS)) {
      assert.equal(counts[key], value, key);
    }
    assert.deepEqual(seed.missingSeedCounts(counts), []);
  });

  it('gives every count it names something to lose', () => {
    for (const [key, value] of Object.entries(seed.SEEDED_COUNTS)) {
      assert.ok(value > 0, key);
    }
  });

  it('flags a count that read back lower than seeded, or not at all', () => {
    const counts = { ...counted(seed.seedProject(1)), scripts: 0 };
    delete (counts as Partial<Counts>).historyEntries;
    assert.deepEqual(seed.missingSeedCounts(counts), [
      { key: 'scripts', seeded: 1, read: 0 },
      { key: 'historyEntries', seeded: 5, read: 0 },
    ]);
  });

  it('keeps the script in a shape the server stores (an id, a Cast, a time and its text)', () => {
    const [script] = seed.seedProject(1).settings.tools.scene.scripts as Array<Record<string, unknown>>;
    assert.equal(typeof script.id, 'string');
    assert.equal(typeof script.castId, 'string');
    assert.equal(typeof script.updatedAt, 'number');
    assert.ok(typeof script.source === 'string' && script.source.trim().length > 0);
  });
});
