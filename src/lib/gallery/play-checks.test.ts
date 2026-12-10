import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  checksOffByChoice,
  mergeGalleryPlayChecks,
  uncheckedCheckPhrase,
  uncheckedFromMessage,
  visionUncheckedEntries,
} from './play-checks';

describe('play checks: checks that could not run (2026-12-06)', () => {
  it('only the LLM switched off is a choice; every other reason is a failure', () => {
    assert.equal(checksOffByChoice('off'), true);
    for (const reason of ['novision', 'busy', 'timeout', 'gpu', 'unreachable', 'other'] as const) {
      assert.equal(checksOffByChoice(reason), false, reason);
    }
  });

  it('a marks check that could not run: its reason read from its words', () => {
    assert.deepEqual(
      uncheckedFromMessage('marks', 'The marks check needs a vision model on the LLM server.', 5),
      { check: 'marks', reason: 'novision', at: 5 }
    );
    assert.deepEqual(uncheckedFromMessage('marks', 'The LLM request timed out after 90s', 5), {
      check: 'marks',
      reason: 'timeout',
      at: 5,
    });
    // Words no reason knows are kept as the detail.
    const odd = uncheckedFromMessage('pose', new Error('HTTP 502'), 5);
    assert.deepEqual(odd, { check: 'pose', reason: 'other', detail: 'HTTP 502', at: 5 });
    assert.equal(uncheckedCheckPhrase(odd), 'the pose and gesture not checked (HTTP 502)');
  });

  it('a pose vision call’s unanswered questions become pose and realism entries', () => {
    assert.deepEqual(visionUncheckedEntries(undefined), []);
    assert.deepEqual(visionUncheckedEntries({ pose: 'busy', realism: 'off' }, 3), [
      { check: 'pose', reason: 'busy', at: 3 },
      { check: 'realism', reason: 'off', at: 3 },
    ]);
  });

  it('recorded beside a pose score, the pose entry stays; a later check that ran clears it', () => {
    const first = mergeGalleryPlayChecks(
      undefined,
      { pose: 0.8, poseMiss: false, unchecked: visionUncheckedEntries({ pose: 'busy' }, 1) },
      1
    );
    assert.deepEqual(
      first.unchecked?.map(entry => [entry.check, entry.reason]),
      [['pose', 'busy']]
    );
    // The marks check ran and passed (marksMissing ''): marks cleared, pose kept.
    const marks = mergeGalleryPlayChecks(
      { ...first, unchecked: [...first.unchecked!, uncheckedFromMessage('marks', 'busy', 1)] },
      { marksMissing: '' },
      2
    );
    assert.deepEqual(
      marks.unchecked?.map(entry => entry.check),
      ['pose']
    );
    const again = mergeGalleryPlayChecks(marks, { pose: 0.8, poseMiss: false }, 3);
    assert.equal(again.unchecked, undefined);
  });
});

describe('play checks merged: the state read and the screen side (2026-12-08)', () => {
  it('stateDropped, faceSide and crossesLine are kept — they were dropped before', () => {
    const first = mergeGalleryPlayChecks(
      undefined,
      { stateDropped: ' the red umbrella (from 1A) ', faceSide: 'left', crossesLine: true },
      1
    );
    assert.equal(first.stateDropped, 'the red umbrella (from 1A)');
    assert.equal(first.faceSide, 'left');
    assert.equal(first.crossesLine, true);
    // Nothing dropped: '' kept (the read ran, so the page doesn't read it again).
    assert.equal(mergeGalleryPlayChecks(first, { stateDropped: '' }, 2).stateDropped, '');
    // Not given: kept as they were.
    const kept = mergeGalleryPlayChecks(first, { pose: 0.9 }, 3);
    assert.equal(kept.faceSide, 'left');
    assert.equal(kept.crossesLine, true);
    // On its side now: the note goes; a bad side is dropped.
    const next = mergeGalleryPlayChecks(
      first,
      { crossesLine: false, faceSide: 'up' as never },
      4
    );
    assert.equal(next.crossesLine, undefined);
    assert.equal(next.faceSide, undefined);
  });
});
