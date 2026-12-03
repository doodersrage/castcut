import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { storyArcCheck, storyShapeFor, storyShapeLine } from './story-shape';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `m${i + 1}`);

describe('a short’s story shape', () => {
  it('scales with the moments: two have a hook and a payoff; three or more a turn about two thirds in', () => {
    assert.equal(storyShapeFor(['only']), null);
    assert.deepEqual(storyShapeFor(ids(2)), { hook: 'm1', payoff: 'm2' });
    assert.deepEqual(storyShapeFor(ids(3)), { hook: 'm1', turn: 'm2', payoff: 'm3' });
    assert.deepEqual(storyShapeFor(ids(4)), { hook: 'm1', turn: 'm3', payoff: 'm4' });
    assert.deepEqual(storyShapeFor(ids(12)), { hook: 'm1', turn: 'm8', payoff: 'm12' });
    for (let n = 3; n <= 12; n++) {
      const shape = storyShapeFor(ids(n))!;
      assert.notEqual(shape.turn, shape.hook);
      assert.notEqual(shape.turn, shape.payoff);
    }
  });

  it('the writer is told which moment is which', () => {
    const line = storyShapeLine(['morning', 'noon', 'evening', 'night']);
    assert.match(line, /"morning" is the hook/);
    assert.match(line, /"evening" is the turn/);
    assert.match(line, /"night" is the payoff/);
    assert.match(line, /build towards it/);
    assert.doesNotMatch(storyShapeLine(['a', 'b']), /turn/);
    assert.equal(storyShapeLine(['a']), '');
  });
});

describe('the plan’s check: does anything change from the first moment to the last?', () => {
  it('the same place and the same action: a note', () => {
    const note = storyArcCheck([
      { title: 'Coffee', beat: 'sitting at the window sipping coffee', setting: 'sunny kitchen' },
      { title: 'Reading', beat: 'walking in the park', setting: 'park' },
      { title: 'Coffee again', beat: 'sitting at the window sipping coffee', setting: 'sunny kitchen' },
    ]);
    assert.equal(note?.changes, false);
    assert.match(note!.note, /end where it began/);
  });

  it('a different place or action: fine, nothing said', () => {
    assert.deepEqual(
      storyArcCheck([
        { beat: 'standing at the door with a suitcase', setting: 'small flat' },
        { beat: 'sitting on the beach laughing', setting: 'sunny beach' },
      ]),
      { changes: true, note: '' }
    );
    assert.equal(storyArcCheck([{ beat: 'one' }, { beat: '' }]), null);
  });
});
