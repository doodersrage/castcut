import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lossQuestion } from '../app/loss-question';
import { shotDeletePromptText, shotRunDiscardQuestion, unkeptTakeRemoveLoss } from './shot-loss';

describe('Shot delete prompt & Discard run (UI2 H1/H2/H3/H4)', () => {
  it('names take count and kept take, and notes takes stay in Gallery (H1/H2)', () => {
    assert.equal(
      shotDeletePromptText({ name: 'Kitchen entry', takeCount: 4, hasKeptTake: true }),
      'Delete Kitchen entry? It has 4 takes (including its kept take); ordinary takes stay in the Gallery, and takes cut from a scene’s master stay in ComfyUI’s output folder.'
    );
    assert.equal(
      shotDeletePromptText({ name: 'Kitchen entry', takeCount: 1, hasKeptTake: false }),
      'Delete Kitchen entry? It has 1 take; ordinary takes stay in the Gallery, and takes cut from a scene’s master stay in ComfyUI’s output folder.'
    );
    assert.equal(
      shotDeletePromptText({ name: 'Empty shot', takeCount: 0, hasKeptTake: false }),
      'Delete Empty shot?'
    );
  });

  it('includes shot count and danger tone on Discard run (H4)', () => {
    const q = lossQuestion(shotRunDiscardQuestion(12));
    assert.equal(q.title, 'Discard this run (12 shots)?');
    assert.equal(q.confirmLabel, 'Discard run');
    assert.equal(q.tone, 'danger');

    const empty = lossQuestion(shotRunDiscardQuestion(0));
    assert.equal(empty.title, 'Discard this run?');
  });

  it('builds Undo notice and notices-off question for an unkept take (H3)', () => {
    const loss = unkeptTakeRemoveLoss(3);
    assert.equal(loss.text, 'Removed take 3');
    const q = lossQuestion(loss.ask);
    assert.equal(q.title, 'Remove take 3?');
    assert.equal(q.tone, 'danger');
  });
});
