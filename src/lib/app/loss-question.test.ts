import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { countOf, joinLosses, lossQuestion } from './loss-question';

describe('lossQuestion (the delete rule: a counted question, danger, never "Are you sure")', () => {
  it('names what goes and how many, in one question', () => {
    const q = lossQuestion({ what: 'Delete', lost: ['12 takes', 'their clips'] });
    assert.equal(q.title, 'Delete 12 takes and their clips?');
    assert.equal(q.tone, 'danger');
    assert.equal(q.confirmLabel, 'Delete');
    assert.equal(q.cancelLabel, 'Cancel');
    assert.equal(q.body, undefined);
  });

  it('says what stays in the body, and takes its own answer label and test id', () => {
    const q = lossQuestion({
      what: 'Remove this render and delete',
      lost: ['its file (film.mp4, 412 MB)', 'its stems'],
      kept: ' Your cut stays; you can render it again as it is now. ',
      confirmLabel: 'Delete files',
      testId: 'x-question',
    });
    assert.equal(q.title, 'Remove this render and delete its file (film.mp4, 412 MB) and its stems?');
    assert.equal(q.body, 'Your cut stays; you can render it again as it is now.');
    assert.equal(q.confirmLabel, 'Delete files');
    assert.equal(q.testId, 'x-question');
  });

  it('refuses a question that names nothing, or asks "Are you sure"', () => {
    assert.throws(() => lossQuestion({ what: 'Delete', lost: [] }));
    assert.throws(() => lossQuestion({ what: ' ', lost: ['3 shots'] }));
    assert.throws(() => lossQuestion({ what: 'Are you sure you want to delete', lost: ['3 shots'] }));
    assert.throws(() => lossQuestion({ what: 'Delete', lost: ['3 shots'], kept: 'Are you SURE?' }));
  });

  it('joins losses as a sentence, and counts', () => {
    assert.equal(joinLosses(['a']), 'a');
    assert.equal(joinLosses(['a', ' ', 'b']), 'a and b');
    assert.equal(joinLosses(['a', 'b', 'c']), 'a, b and c');
    assert.equal(countOf(1, 'take'), '1 take');
    assert.equal(countOf(12, 'take'), '12 takes');
    assert.equal(countOf(2, 'person', 'people'), '2 people');
  });
});
