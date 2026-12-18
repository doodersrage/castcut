import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
// The script is plain .mjs outside the TypeScript project: loaded by path, typed here.
const SCRIPT = '../../../scripts/e2e-shards.mjs';
type Script = {
  SHARDS: Record<string, string[]>;
  specFiles: () => string[];
  shardProblems: (shards: Record<string, string[]>, specs: string[]) => string[];
};
let script: Script;
before(async () => {
  script = (await import(SCRIPT)) as Script;
});

describe('e2e shards (CI splits the full suite across machines)', () => {
  it('puts every spec file in e2e/ in exactly one shard', () => {
    assert.deepEqual(script.shardProblems(script.SHARDS, script.specFiles()), []);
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
      'new.spec.ts is in no shard: add it to one in scripts/e2e-shards.mjs',
    ]);
  });
});
