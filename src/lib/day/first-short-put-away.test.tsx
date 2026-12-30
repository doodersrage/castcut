/** A Cast's first Short, with no picture yet: put away whole when another Cast is picked. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { act } from 'react';
import { ada, bea, board, cid, goneQuiet, held, onShort, openAndWhole, picture, pickOnShort, putAwayWhole, reload, SETTLED, short, wait, withTheApp, writtenShort } from './__tests__/cast-pick-test-helper';

describe('a Cast’s first Short, another Cast picked', () => {
  withTheApp();

  for (const has of ['only words', 'one picture'])
    it(`with ${has}: it is put away whole and comes back`, async () => {
      for (const id of [ada, bea]) await writtenShort(id);
      await onShort();
      await goneQuiet();
      await pickOnShort(cid);
      await goneQuiet();
      for (const [index, slot] of short!.slots.entries())
        await act(async () => short!.updateSlot(slot.id, { sceneHints: `first ${index}` }));
      await wait(SETTLED);
      await goneQuiet();
      if (has === 'one picture') {
        await act(async () =>
          short!.updateToolSettings({ stills: [picture('hers', 'morning')], stillsCharacterId: cid } as never)
        );
        await goneQuiet();
      }
      const hers = { ...held(board()), words: ['first 0', 'first 1'] };
      assert.equal(board().shortLink?.castId, cid);
      await pickOnShort(bea);
      const check = (when: string) => {
        openAndWhole(bea, when);
        putAwayWhole(ada, when);
        assert.deepEqual(held(board().parkedDays?.[cid]), hers, `hers put away, ${when}`);
      };
      check('at once');
      await wait(SETTLED);
      check('later');
      await reload();
      check('after a reload');
      await pickOnShort(cid);
      assert.deepEqual(held(board()), hers, 'opened again');
    });
});
