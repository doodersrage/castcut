import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lossQuestion } from '../app/loss-question';
import type { CutAddedScenes } from './cut-added-scenes';
import {
  cutAddedSceneTakeOutLoss,
  cutVersionDeleteQuestion,
  removeCutAddedSceneAt,
  restoreCutAddedSceneAt,
} from './cut-loss';
import type { CutVersion } from './cut-room';

describe('Cut version delete question (UI2 U3)', () => {
  it('names the version and gives no shot count, even with a queued extra in the order', () => {
    // A bridge still rendering is in `order` (useCutRoom adds its key when queued) but would not
    // play; an excluded shot and a stale edit key are stored too. None of them may be counted,
    // and the stored version can't say which shots it plays, so no number is shown.
    const version: CutVersion = {
      id: 'v1',
      name: 'Reel',
      savedAt: 1,
      options: {
        shotEdits: {
          order: ['scenes:a', 'added:b-pending', 'scenes:b', 'scenes:excluded'],
          shots: {
            'scenes:a': { holdSec: 2 },
            'scenes:gone': { holdSec: 3 },
            'scenes:excluded': { include: false },
          },
        },
      } as unknown as CutVersion['options'],
      extras: [
        { key: 'added:b-pending', kind: 'bridge', from: 'scenes:a', to: 'scenes:b', status: 'rendering' },
      ],
    };
    const q = lossQuestion(cutVersionDeleteQuestion(version));
    assert.equal(q.title, 'Delete the version “Reel”?');
    assert.doesNotMatch(q.title, /\d/);
    assert.equal(q.body, 'The cut you are editing stays as it is.');
    assert.equal(q.confirmLabel, 'Delete version');
    assert.equal(q.tone, 'danger');
  });

  it('asks about an older version with no stored keys, and an unnamed one', () => {
    const legacy: CutVersion = { id: 'v0', name: 'Old cut', savedAt: 1 };
    assert.equal(lossQuestion(cutVersionDeleteQuestion(legacy)).title, 'Delete the version “Old cut”?');
    assert.equal(lossQuestion(cutVersionDeleteQuestion(undefined)).title, 'Delete this version?');
  });
});

describe('Cut added scenes take-out Undo helpers (UI2 U5)', () => {
  it('formats the Undo notice and fallback question with shot count and script name', () => {
    const multi = cutAddedSceneTakeOutLoss({ scriptName: 'Her morning', shots: 3 });
    assert.equal(multi.text, 'Took out 3 shots from “Her morning”');
    const q = lossQuestion(multi.ask);
    assert.equal(q.title, 'Take out 3 shots from “Her morning”?');
    assert.equal(q.tone, 'danger');

    const one = cutAddedSceneTakeOutLoss({ scriptName: 'Her morning', shots: 1 });
    assert.equal(one.text, 'Took out 1 shot from “Her morning”');

    const zero = cutAddedSceneTakeOutLoss({ scriptName: 'Her morning', shots: 0 });
    assert.equal(zero.text, 'Took out added scenes from “Her morning”');
    assert.equal(lossQuestion(zero.ask).title, 'Take out the added scenes from “Her morning”?');
  });

  it('removes and restores an added-scenes entry at its original index without duplicating', () => {
    const a: CutAddedScenes = { scriptId: 's1', sceneIds: ['a1'] };
    const b: CutAddedScenes = { scriptId: 's2', sceneIds: ['b1', 'b2'], toScriptId: 'ep' };
    const c: CutAddedScenes = { scriptId: 's3', sceneIds: ['c1'] };
    const removed = removeCutAddedSceneAt([a, b, c], b);
    assert.equal(removed.index, 1);
    assert.deepEqual(removed.next, [a, c]);

    // Restores at index 1 using value equality.
    const restored = restoreCutAddedSceneAt(removed.next, { ...b }, removed.index);
    assert.deepEqual(restored, [a, b, c]);

    // Calling undo again does not duplicate the entry.
    assert.deepEqual(restoreCutAddedSceneAt(restored, b, removed.index), [a, b, c]);

    // Clamps cleanly if the list shrank before Undo.
    assert.deepEqual(restoreCutAddedSceneAt([], b, 4), [b]);
  });
});
