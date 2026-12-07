import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clipOomKey,
  isComfyOutOfMemory,
  normalizeRunOutOfMemory,
  outOfMemoryLine,
  withOomFailure,
  withOomSettled,
} from './run-oom';
import { normalizeSceneRun, type SceneRun } from './scene-run';

const run = (extra: Partial<SceneRun> = {}): SceneRun => ({
  id: 'r',
  castId: 'c',
  label: 'Run',
  items: [{ sceneId: 's1', include: true }],
  maxTakes: 8,
  maxMinutes: 30,
  skipKept: true,
  state: 'running',
  position: 0,
  log: [],
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

describe('a take ComfyUI ran out of memory on (run-oom.ts)', () => {
  it('knows ComfyUI’s out-of-memory errors from the take’s failure text', () => {
    for (const message of [
      'KSampler #3: Allocation on device 0 would exceed allowed memory. (out of memory)',
      'torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB',
      'LTXVSampler #40: HIP out of memory.',
      'CUDA_ERROR_OUT_OF_MEMORY',
    ]) {
      assert.equal(isComfyOutOfMemory(message), true, message);
    }
    for (const message of [
      'VAEDecode #8: CUDA error: an illegal memory access was encountered',
      'execution_error',
      'Prompt outputs failed validation',
      'it timed out',
      '',
      undefined,
    ]) {
      assert.equal(isComfyOutOfMemory(message), false, String(message));
    }
  });

  it('retried once per take: counted when it fails, recovered when its retry lands', () => {
    const first = withOomFailure(run(), 's1');
    assert.equal(first.retry, true);
    assert.deepEqual(first.run.outOfMemory, { takes: 1, recovered: 0, retrying: ['s1'] });
    const landed = withOomSettled(first.run, 's1', true);
    assert.deepEqual(landed.outOfMemory, { takes: 1, recovered: 1 });
    // A later take of the same Scene (a redo) is a new take: once more.
    assert.equal(withOomFailure(landed, 's1').retry, true);
  });

  it('its retry out of memory too: not retried again, not counted twice', () => {
    const first = withOomFailure(run(), clipOomKey('s1')).run;
    const again = withOomFailure(first, clipOomKey('s1'));
    assert.equal(again.retry, false);
    assert.deepEqual(again.run.outOfMemory, { takes: 1, recovered: 0 });
  });

  it('a take that was no retry settles nothing; a retry failing otherwise is not recovered', () => {
    const plain = run();
    assert.equal(withOomSettled(plain, 's1', true), plain);
    const failed = withOomSettled(withOomFailure(plain, 's1').run, 's1', false);
    assert.deepEqual(failed.outOfMemory, { takes: 1, recovered: 0 });
  });

  it('says it in What it did', () => {
    assert.equal(outOfMemoryLine(undefined), '');
    assert.equal(outOfMemoryLine({ takes: 0, recovered: 0 }), '');
    assert.equal(
      outOfMemoryLine({ takes: 3, recovered: 2 }),
      'Out of memory: 3 takes — the LLM was unloaded and each retried once (2 recovered).'
    );
  });

  it('a retry still out of memory with other models loaded: said, and kept as stored', () => {
    assert.equal(
      outOfMemoryLine({ takes: 1, recovered: 0, alsoLoaded: ['a', 'b'] }),
      'Out of memory: 1 take — the LLM was unloaded and it was retried once (0 recovered). Still out of memory; a, b are also loaded and are taking room.'
    );
    assert.deepEqual(normalizeRunOutOfMemory({ takes: 1, recovered: 0, alsoLoaded: ['a', 'a', 3, ' '] }), {
      takes: 1,
      recovered: 0,
      alsoLoaded: ['a'],
    });
  });

  it('normalised as stored: old runs have none, bad values dropped', () => {
    assert.equal(normalizeRunOutOfMemory(undefined), undefined);
    assert.equal(normalizeRunOutOfMemory('3'), undefined);
    assert.equal(normalizeRunOutOfMemory({ takes: 0, recovered: 4 }), undefined);
    assert.deepEqual(normalizeRunOutOfMemory({ takes: 2.4, recovered: 9, retrying: ['s1', 4, ''] }), {
      takes: 2,
      recovered: 2,
      retrying: ['s1'],
    });
    assert.deepEqual(normalizeRunOutOfMemory({ takes: 1, recovered: -1 }), { takes: 1, recovered: 0 });
    // Through the run's normaliser: a run stored before 2026-12-06 loads without it.
    const old = normalizeSceneRun(JSON.parse(JSON.stringify(run())));
    assert.equal(old?.outOfMemory, undefined);
    const kept = normalizeSceneRun({ ...run(), outOfMemory: { takes: 2, recovered: 1 } });
    assert.deepEqual(kept?.outOfMemory, { takes: 2, recovered: 1 });
    assert.equal(normalizeSceneRun({ ...run(), outOfMemory: 'lots' })?.outOfMemory, undefined);
  });
});
