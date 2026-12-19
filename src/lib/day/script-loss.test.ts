import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lossQuestion } from '../app/loss-question';
import {
  MADE_SHOT_REMOVE_QUESTION,
  plannedShotRemoveLoss,
  removePlannedShotAt,
  restorePlannedShotAt,
  scriptDeleteQuestion,
  scriptReimportQuestion,
} from './script-loss';
import type { PlannedShot } from './script-shots';

const shot = (id: string): PlannedShot => ({
  id,
  sceneId: 's1',
  purpose: 'establishing',
  framing: 'full',
  who: [],
  seconds: 4,
  action: `Action ${id}`,
});

describe('Script delete question (UI2 C1)', () => {
  it('names the script, scenes, planned shots, bible, and offers Archive', () => {
    const q = lossQuestion(
      scriptDeleteQuestion({
        name: 'The Rooftop',
        sceneCount: 6,
        plannedShotCount: 14,
        hasBible: true,
      })
    );
    assert.equal(
      q.title,
      'Delete the script “The Rooftop”, 6 scenes, 14 planned shots and its story bible?'
    );
    assert.match(q.body ?? '', /Archive/);
    assert.equal(q.confirmLabel, 'Delete script');
    assert.equal(q.tone, 'danger');
  });

  it('omits zero counts and missing bible', () => {
    const q = lossQuestion(
      scriptDeleteQuestion({
        name: 'Empty',
        sceneCount: 0,
        plannedShotCount: 0,
        hasBible: false,
      })
    );
    assert.equal(q.title, 'Delete the script “Empty”?');
  });
});

describe('Script re-import question (UI2 C3)', () => {
  it('skips the confirm when nothing is changed or removed', () => {
    assert.equal(
      scriptReimportQuestion({
        name: 'Ep 1',
        changed: 0,
        added: 2,
        removed: 0,
        removedWithShots: 0,
      }),
      null
    );
  });

  it('asks with counts, kept-shots note, and Undo note when scenes change or are removed', () => {
    const input = scriptReimportQuestion({
      name: 'Ep 1',
      changed: 1,
      added: 2,
      removed: 1,
      removedWithShots: 1,
    });
    assert.ok(input);
    const q = lossQuestion(input);
    assert.equal(q.title, 'Replace “Ep 1” with this version?');
    assert.match(q.body ?? '', /1 changed, 2 new, 1 removed\./);
    assert.match(q.body ?? '', /Shots made from removed scenes stay/);
    assert.match(q.body ?? '', /Undo on this page until you change the script again \(or reload the page\)\./);
    assert.doesNotMatch(q.body ?? '', /until you leave this script/);
    assert.equal(q.tone, 'danger');
  });
});

describe('Script planned shot removal Undo helpers (UI2 C4)', () => {
  it('builds the Undo notice, notices-off question, and made-shot question', () => {
    const loss = plannedShotRemoveLoss('2B');
    assert.equal(loss.text, 'Removed shot 2B');
    const q = lossQuestion(loss.ask);
    assert.equal(q.title, 'Remove planned shot 2B?');
    assert.equal(q.tone, 'danger');

    const made = lossQuestion(MADE_SHOT_REMOVE_QUESTION);
    assert.equal(made.title, 'Remove this shot from the list?');
    assert.equal(made.tone, 'danger');
  });

  it('removes and restores a planned shot at its original index without duplicating', () => {
    const a = shot('a');
    const b = shot('b');
    const c = shot('c');
    const removed = removePlannedShotAt([a, b, c], 'b');
    assert.equal(removed.index, 1);
    assert.deepEqual(removed.next, [a, c]);

    const restored = restorePlannedShotAt(removed.next, b, removed.index);
    assert.deepEqual(restored, [a, b, c]);
    assert.deepEqual(restorePlannedShotAt(restored, b, removed.index), [a, b, c]);
    assert.deepEqual(restorePlannedShotAt([], b, 5), [b]);
  });
});
