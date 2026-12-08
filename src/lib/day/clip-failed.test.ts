/**
 * A clip that failed, never silent (the user's rule, 2026-12-08): the take's mark and the run's
 * record, as stored — old saves without them, malformed ones, and a clip landing that clears them.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  normalizeSceneRun,
  runClipFailedEntries,
  withRunClipFailed,
  type SceneRun,
} from './scene-run';
import { normalizeSavedScenes, takeClipFailed, withTakeClipFailed, type SavedScene } from './scenes';

const run = (extra: Record<string, unknown> = {}): SceneRun =>
  normalizeSceneRun({ id: 'r', castId: 'c', items: [], log: [], ...extra })!;

const scene = (take: Record<string, unknown>): SavedScene =>
  normalizeSavedScenes([
    {
      id: 's1',
      castId: 'c',
      name: 'Kitchen',
      slot: { id: 'morning', label: 'Morning' },
      takes: [{ id: 't1', imageUrl: '/t1.png', at: 1, ...take }],
      keptTakeId: 't1',
      createdAt: 1,
      updatedAt: 1,
    },
  ])[0]!;

describe('a clip that failed, as stored', () => {
  it('a run saved before it has no record; a malformed one is dropped, a good one kept', () => {
    assert.equal(run().clipFailed, undefined);
    const read = run({
      clipFailed: {
        s1: { takeId: 't1', reason: '  ComfyUI failed it ', at: 5 },
        s2: { reason: '' },
        s3: 'nope',
        s4: { reason: 'x'.repeat(400) },
      },
    });
    assert.deepEqual(read.clipFailed?.s1, { takeId: 't1', reason: 'ComfyUI failed it', at: 5 });
    assert.equal(read.clipFailed?.s2, undefined);
    assert.equal(read.clipFailed?.s3, undefined);
    assert.equal(read.clipFailed?.s4?.reason.length, 160);
  });

  it('recorded and cleared on the run; the same run when nothing changes', () => {
    const base = run();
    const failed = withRunClipFailed(base, 's1', { takeId: 't1', reason: 'it took too long', at: 2 });
    assert.equal(failed.clipFailed?.s1?.reason, 'it took too long');
    assert.equal(withRunClipFailed(base, 's1', null), base);
    assert.equal(withRunClipFailed(failed, 's1', null).clipFailed, undefined);
  });

  it('a take saved before it has no mark; a take with a clip is never marked', () => {
    assert.equal(scene({}).takes[0]!.clipFailed, undefined);
    assert.equal(scene({ clipFailed: 'ComfyUI gave back no clip' }).takes[0]!.clipFailed, 'ComfyUI gave back no clip');
    assert.equal(scene({ clipUrl: '/c.mp4', clipFailed: 'old' }).takes[0]!.clipFailed, undefined);
    assert.equal(scene({ clipFailed: 42 }).takes[0]!.clipFailed, undefined);
    assert.equal(takeClipFailed({ clipUrl: '/c.mp4', clipFailed: 'old' }), null);
  });

  it('marked on its take, shown in What it did while it has no clip; a clip landing clears both', () => {
    const plain = scene({});
    const marked = withTakeClipFailed(plain, 't1', 'it didn’t queue');
    assert.equal(takeClipFailed(marked.takes[0]), 'it didn’t queue');
    assert.equal(withTakeClipFailed(marked, 't1', 'it didn’t queue'), marked, 'unchanged');
    assert.equal(withTakeClipFailed(marked, 't1', undefined).takes[0]!.clipFailed, undefined);
    const failed = withRunClipFailed(run(), 's1', { takeId: 't1', reason: 'it didn’t queue', at: 1 });
    assert.deepEqual(runClipFailedEntries(failed, [marked]), [
      { sceneId: 's1', sceneName: 'Kitchen', line: 'Kitchen: clip failed: it didn’t queue; showing the still' },
    ]);
    const landed = { ...marked, takes: [{ ...marked.takes[0]!, clipUrl: '/c.mp4' }] };
    assert.equal(runClipFailedEntries(failed, [landed]).length, 0);
    assert.equal(normalizeSavedScenes([landed])[0]!.takes[0]!.clipFailed, undefined);
  });
});
