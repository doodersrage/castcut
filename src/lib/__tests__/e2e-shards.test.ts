import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, describe, it } from 'node:test';
// The script is plain .mjs outside the TypeScript project: loaded by path, typed here.
const SCRIPT = '../../../scripts/e2e-shards.mjs';
type Script = {
  SHARDS: Record<string, string[]>;
  NEW_FILE_SHARDS: string[];
  shardForNewFile: (file: string) => string;
  assignedShards: (shards: Record<string, string[]>, specs: string[]) => Record<string, string[]>;
  specFiles: () => string[];
  shardProblems: (shards: Record<string, string[]>, specs: string[]) => string[];
};
let script: Script;
before(async () => {
  script = (await import(SCRIPT)) as Script;
});

describe('e2e shards (CI splits the full suite across machines)', () => {
  it('puts every spec file in e2e/ in exactly one shard', () => {
    const specs = script.specFiles();
    const shards = script.assignedShards(script.SHARDS, specs);
    assert.deepEqual(script.shardProblems(shards, specs), []);
    assert.deepEqual(Object.values(shards).flat().sort(), specs);
  });

  it('runs a new spec file without a line in the lists, and only that one is added', () => {
    const specs = [...script.specFiles(), 'brand-new.spec.ts', 'folder/another-new.spec.ts'];
    const shards = script.assignedShards(script.SHARDS, specs);
    assert.deepEqual(script.shardProblems(shards, specs), []);
    for (const file of ['brand-new.spec.ts', 'folder/another-new.spec.ts']) {
      const at = Object.keys(shards).filter(shard => shards[shard].includes(file));
      assert.deepEqual(at, [script.shardForNewFile(file)]);
      assert.ok(script.NEW_FILE_SHARDS.includes(at[0]));
    }
    // Listed files stay where they are, and the lists themselves aren't changed.
    for (const [shard, files] of Object.entries(script.SHARDS)) {
      assert.deepEqual(shards[shard].slice(0, files.length), files);
      assert.ok(!files.includes('brand-new.spec.ts'));
    }
  });

  it('keeps a new spec file on its machine when another one is added', () => {
    const [one, two] = [['b-new.spec.ts'], ['a-new.spec.ts', 'b-new.spec.ts', 'c-new.spec.ts']].map(
      added => script.assignedShards(script.SHARDS, [...script.specFiles(), ...added])
    );
    const of = (shards: Record<string, string[]>) =>
      Object.keys(shards).find(shard => shards[shard].includes('b-new.spec.ts'));
    assert.equal(of(one), of(two));
  });

  it('spreads new spec files over the machines with room', () => {
    const used = new Set(
      Array.from({ length: 40 }, (_, i) => script.shardForNewFile(`feature-${i}.spec.ts`))
    );
    assert.deepEqual([...used].sort(), script.NEW_FILE_SHARDS);
    for (const shard of script.NEW_FILE_SHARDS) assert.ok(script.SHARDS[shard]);
  });

  it('names a spec in no shard, in two, or missing from e2e/', () => {
    const problems = script.shardProblems({ 1: ['a.spec.ts', 'b.spec.ts'], 2: ['b.spec.ts', 'gone.spec.ts'] }, [
      'a.spec.ts',
      'b.spec.ts',
      'new.spec.ts',
    ]);
    assert.deepEqual(problems, [
      'b.spec.ts is in shard 1 and shard 2',
      'gone.spec.ts is in shard 2 but not in e2e/',
      'new.spec.ts is in no shard',
    ]);
  });

  it('has a CI machine for every shard, and no machine for a shard that is not there', () => {
    const ci = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const machines = [...ci.matchAll(/- shard: (\S+)\n\s+full: true/g)].map(match => match[1]);
    assert.deepEqual(machines, Object.keys(script.SHARDS));
  });

  it('runs every unit-test shard', () => {
    const ci = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const listed = ci.match(/shard: \[([\d, ]+)\]/)?.[1].split(',').map(Number) ?? [];
    const of = Number(ci.match(/run: node scripts\/run-unit-tests\.mjs --test-shard=\$\{\{ matrix\.shard \}\}\/(\d+)/)?.[1]);
    // `npm test -- --test-shard=…` gives the option to that script's last command: no split.
    assert.ok(of > 0);
    assert.match(ci, /run: npm run compose:validate\n/);
    assert.deepEqual(
      listed,
      Array.from({ length: of }, (_, i) => i + 1)
    );
  });
});
