/** Moments a take fills in or redraws are its Short's; another Short's never are (pressed-board.ts). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DaySlot } from './planner';
import { BoardLeft, pressedBoard } from './pressed-board';

const plan = (words: string) =>
  ['morning', 'night'].map(id => ({
    id,
    label: id,
    location: `${words} place`,
    sceneHints: `${words} beat`,
  })) as DaySlot[];

describe('a Short without a script', () => {
  /** The page, with `slots` on it. (No one is stored as open here, so no Cast is.) */
  const page = (slots: DaySlot[]) => ({ castId: undefined, short: { slots } });
  const press = (now: { page: ReturnType<typeof page> }) =>
    pressedBoard('day', { id: undefined }, () => now.page);

  it('stays the same one with moments redrawn for a take, and back again', () => {
    const now = { page: page(plan('old')) };
    const board = press(now);
    board.write(plan('redrawn'), () => {
      now.page = page(plan('redrawn'));
      // (What stores them asks as well.)
      assert.ok(board.same());
    });
    assert.ok(board.same());
    now.page = page(plan('old'));
    assert.ok(board.same());
    now.page = page(plan('other'));
    assert.equal(board.same(), false);
  });

  it('is not the one opened between the redraw and the save', () => {
    const now = { page: page(plan('old')) };
    const board = press(now);
    now.page = page(plan('other'));
    assert.throws(() => board.write(plan('redrawn'), () => assert.fail('saved')), BoardLeft);
    assert.equal(board.same(), false);
  });

  it('a save that fails is not taken for one that worked', () => {
    const now = { page: page(plan('old')) };
    const board = press(now);
    const fails = () => {
      throw new Error('full');
    };
    assert.throws(() => board.write(plan('redrawn'), fails), /full/);
    now.page = page(plan('other'));
    assert.equal(board.same(), false);
  });

  it('a queue goes on after a take that redrew them, and stops at another Short', async () => {
    const now = { page: page(plan('old')) };
    const loop = press(now);
    const asked: string[] = [];
    await loop.inTurn([...plan('old'), ...plan('old')], 'moments', async slot => {
      asked.push(slot.label);
      if (asked.length === 1) {
        press(now).write(plan('redrawn'), () => (now.page = page(plan('redrawn'))));
        loop.wrote(plan('redrawn'));
      }
      if (asked.length === 3) now.page = page(plan('other'));
    });
    assert.equal(asked.length, 3);
  });
});
