/** How long until what waits for the adult check is asked about again. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { askAgainWaits } from './ask-again-wait';

const realNow = Date.now;
let now = 0;
beforeEach(() => {
  now = 1_000_000;
  Date.now = () => now;
});
afterEach(() => {
  Date.now = realNow;
});
/** After this, how many seconds until it may be asked about again? */
function wait(due: () => boolean): number {
  const from = now;
  while (!due()) now += 1000;
  return (now - from) / 1000;
}

describe('the wait until it is asked about again', () => {
  it('grows while no model answers, and starts over after an answer', () => {
    const waits = askAgainWaits();
    const next = (noModel: boolean) => {
      waits.started('a');
      waits.ended('a', noModel);
      return wait(() => waits.due('a'));
    };
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(() => next(true)), [30, 60, 120, 240, 480, 600, 600]);
    assert.equal(next(false), 600);
    assert.equal(next(true), 30);
  });

  it('is the whole one while a try runs, whatever the one before it said', () => {
    const waits = askAgainWaits();
    waits.started('a');
    waits.ended('a', true);
    now += 30_000;
    waits.started('a');
    assert.equal(waits.running('a'), true);
    assert.equal(wait(() => waits.due('a')), 600);
  });

  it('goes by its own tries only', () => {
    const waits = askAgainWaits();
    waits.ended('a', true);
    waits.ended('b', false);
    assert.equal(wait(() => waits.due('a')), 30);
    assert.equal(waits.due('b'), false);
    assert.equal(waits.due('c'), true);
  });
});
