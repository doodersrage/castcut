import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lossQuestion } from '../app/loss-question';
import { shotDeletePromptText, shotRunDiscardQuestion, unkeptTakeRemoveLoss } from './shot-loss';

describe('Shot delete prompt & Discard run (UI2 H1/H2/H3/H4)', () => {
  it('names take count and kept take, and notes takes stay in Gallery (H1/H2)', () => {
    assert.equal(
      shotDeletePromptText({ name: 'Kitchen entry', takeCount: 4, hasKeptTake: true }),
      'Delete Kitchen entry? It has 4 takes (including its kept take); they stay in the Gallery.'
    );
    assert.equal(
      shotDeletePromptText({ name: 'Kitchen entry', takeCount: 1, hasKeptTake: false }),
      'Delete Kitchen entry? It has 1 take; they stay in the Gallery.'
    );
    assert.equal(
      shotDeletePromptText({ name: 'Empty shot', takeCount: 0, hasKeptTake: false }),
      'Delete Empty shot? Its takes stay in the Gallery.'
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

  it('a take that pushes an older item out of Recently deleted: the notice and the question say so (#446)', () => {
    const lost =
      "Recently deleted keeps only the newest 200 items, so 1 older item can't be restored.";
    const loss = unkeptTakeRemoveLoss(3, 200);
    assert.equal(loss.text, `Removed take 3. ${lost}`);
    assert.equal(
      lossQuestion(loss.ask).body,
      `It stays in the Gallery and in Recently deleted. ${lost}`
    );
    assert.equal(unkeptTakeRemoveLoss(3, 199).text, 'Removed take 3');
  });
});
