import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lossQuestion } from '../app/loss-question';
import type { CutAddedScenes } from './cut-added-scenes';
import {
  cutAddedSceneTakeOutLoss,
  cutVersionDeleteQuestion,
  cutVersionShotCount,
  removeCutAddedSceneAt,
  restoreCutAddedSceneAt,
} from './cut-loss';
import type { CutVersion } from './cut-room';

describe('Cut version delete question (UI2 U3)', () => {
  it('counts distinct included shots across order, shot edits, and ready extras', () => {
    const version: CutVersion = {
      id: 'v1',
      name: 'Reel',
      savedAt: 1,
      options: {
        shotEdits: {
          order: ['scenes:a', 'scenes:b', 'scenes:excluded', 'added:t1'],
          shots: {
            'scenes:a': { holdSec: 2 },
            'scenes:c': { holdSec: 3 },
            'scenes:excluded': { include: false },
          },
        },
      } as unknown as CutVersion['options'],
      extras: [
        { key: 'added:t1', kind: 'text', text: 'Title' },
        { key: 'added:b1', kind: 'bridge', from: 'scenes:a', to: 'scenes:b', status: 'ready', url: '/b.mp4' },
        { key: 'added:b2', kind: 'bridge', from: 'scenes:b', to: 'scenes:c', status: 'failed' },
      ],
    };
    assert.equal(cutVersionShotCount(version), 5);
    const q = lossQuestion(cutVersionDeleteQuestion(version));
    assert.equal(q.title, 'Delete the version “Reel” (5 shots)?');
    assert.equal(q.body, 'The cut you are editing stays as it is.');
    assert.equal(q.confirmLabel, 'Delete version');
    assert.equal(q.tone, 'danger');
  });

  it('uses singular for 1 shot and omits the count when an older version stored no keys', () => {
    const one: CutVersion = {
      id: 'v1',
      name: 'Teaser',
      savedAt: 1,
      options: { shotEdits: { order: ['scenes:a'] } } as unknown as CutVersion['options'],
    };
    assert.equal(lossQuestion(cutVersionDeleteQuestion(one)).title, 'Delete the version “Teaser” (1 shot)?');

    const legacy: CutVersion = { id: 'v0', name: 'Old cut', savedAt: 1 };
    assert.equal(cutVersionShotCount(legacy), 0);
    assert.equal(lossQuestion(cutVersionDeleteQuestion(legacy)).title, 'Delete the version “Old cut”?');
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
