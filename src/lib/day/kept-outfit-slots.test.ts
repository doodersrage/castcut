import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { DayToolCache } from '../play/settings';
import { keptOutfitSlots } from './kept-outfit-slots';
import { dayAfterOutfitHandoff } from './outfit-scope';
import { daySlotsForLength, type DaySlot } from './planner';

it('an outfit kept on Outfit goes on the moments the Short shows, and leaves a hidden one alone (#841)', () => {
  const board = {
    dayLength: 3,
    slots: daySlotsForLength(4).map(slot => ({
      ...slot,
      ...{
        location: 'kitchen',
        sceneHints: 'reading alone',
        wardrobeId: 'old',
        wardrobeAuto: true,
      },
    })) as DaySlot[],
  } as DayToolCache;
  const handed = dayAfterOutfitHandoff(board, { kitId: 'new', at: 1 });
  const next = keptOutfitSlots(board, handed.slots, { wardrobeId: 'new' } as never);
  assert.deepEqual(
    next.map(slot => slot.id),
    ['morning', 'afternoon', 'night', 'evening']
  );
  assert.ok(next.slice(0, 3).every(slot => slot.wardrobeId !== 'old'));
  assert.deepEqual(
    next[3],
    board.slots!.find(slot => slot.id === 'evening')
  );
});
