/**
 * What a Cast has on Short before it has a script (words, a pose, clothes) is put away as theirs
 * when another Cast is opened. It was neither put away nor in a script: the next Cast's Short took
 * its place, and it was gone.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { act } from 'react';
import { applyCharacterRecord, getCharacter } from '../character/os';
import { saveToolSettings } from '../settings/cache';
import type { DaySlot } from './planner';
import { loadSceneScriptStore } from './scene-script-store-client';
import { ada, bea, board, castId, cid, goneQuiet, held, leave, onShort, openAndWhole, picked, pickOnShort, picture, putAwayWhole, reload, saveShared, SETTLED, short, wait, withTheApp, writtenShort } from './__tests__/cast-pick-test-helper';

/** A Cast with no Short, besides {@link cid}. */
const other = castId(0);
const scriptsOf = (id: string) => loadSceneScriptStore().scripts.filter(script => script.castId === id);
const openOnCastPage = async (id: string) => {
  await leave();
  await act(async () => picked(id, patch => void saveShared(patch as object)));
  await wait();
};
const none = async () => {
  await onShort();
  await act(async () => short!.updateShared({ activeCharacterId: undefined, activeLookId: undefined }));
  await wait();
};
const typeAll = async (change: (index: number) => Partial<DaySlot>) => {
  for (const [index, slot] of short!.slots.entries())
    await act(async () => short!.updateSlot(slot.id, change(index)));
};
const first = (index: number) => ({ sceneHints: `first ${index}` });
const hers = { words: ['first 0', 'first 1'], pictures: [], script: undefined };

/** Ada's and Bea's Shorts put away, a Cast without one open on Short. */
async function startOnCid() {
  for (const id of [ada, bea]) await writtenShort(id);
  await onShort();
  await goneQuiet();
  await pickOnShort(cid);
}

describe('what a Cast has before a script, another Cast opened', () => {
  withTheApp();

  for (const [way, open] of Object.entries({ Short: pickOnShort, 'the Cast page': openOnCastPage }))
    it(`the first words, a Cast with a Short picked on ${way}: put away, back on her cards, then one script`, async () => {
      await startOnCid();
      await typeAll(first);
      await open(bea);
      assert.deepEqual(held(board().parkedDays?.[cid]), hers, 'at once');
      await onShort();
      await wait(SETTLED);
      await goneQuiet();
      assert.deepEqual(held(board().parkedDays?.[cid]), hers, 'later');
      openAndWhole(bea, 'later');
      putAwayWhole(ada, 'later');
      await reload();
      await pickOnShort(cid);
      await wait(SETTLED);
      // On her cards again; Short may have made her script by now.
      const now = { ...hers, script: scriptsOf(cid)[0]?.id };
      assert.deepEqual(held(board()), now, 'opened again');
      assert.deepEqual(held({ slots: short!.slots, stills: short!.stills }).words, hers.words, 'on the page');
      await act(async () => short!.updateSlot(short!.slots[0]!.id, { sceneHints: 'typed on' }));
      await wait(SETTLED);
      await goneQuiet();
      assert.deepEqual(scriptsOf(cid).length, 1);
      assert.match(scriptsOf(cid)[0]!.source, /typed on[^]*first 1/);
      assert.equal(board().shortLink?.scriptId, scriptsOf(cid)[0]!.id);
      await pickOnShort(bea);
      openAndWhole(bea, 'at the end');
      putAwayWhole(ada, 'at the end');
      assert.deepEqual(scriptsOf(cid).length, 1);
    });

  for (const [between, go] of Object.entries({
    'a Cast without a Short': () => pickOnShort(other),
    None: none,
  }))
    it(`the first words, then ${between}, then a Cast with a Short: they stay hers`, async () => {
      await startOnCid();
      await typeAll(first);
      await go();
      assert.deepEqual(held(board()).words, hers.words, 'the cards are taken over');
      await pickOnShort(bea);
      assert.deepEqual(Object.keys(board().parkedDays ?? {}).sort(), [ada, cid].sort());
      await pickOnShort(cid);
      assert.deepEqual(held(board()), hers);
      putAwayWhole(ada, 'at the end');
      putAwayWhole(bea, 'at the end');
    });

  for (const [what, change] of [
    ['a pose', { poseLayout: 'sit' }],
    ['clothes picked by hand', { wardrobeId: 'coat', wardrobeAuto: undefined }],
  ] as const)
    it(`only ${what} on cards taken over: kept as hers`, async () => {
      await startOnCid();
      await act(async () => short!.updateSlot(short!.slots[0]!.id, change as Partial<DaySlot>));
      const [key] = Object.keys(change) as (keyof DaySlot)[];
      const mine = short!.slots[0]![key!];
      assert.ok(mine);
      await pickOnShort(bea);
      assert.equal(board().parkedDays?.[cid]?.slots?.[0]?.[key!], mine);
      await pickOnShort(cid);
      assert.equal(short!.slots[0]![key!], mine);
      putAwayWhole(ada, 'at the end');
      putAwayWhole(bea, 'at the end');
    });

  for (const [way, open] of Object.entries({ Short: pickOnShort, 'the Cast page': openOnCastPage }))
    for (const photo of [false, true])
      it(`cards only taken over${photo ? ', with a clothing photo' : ''}: not stored again, on ${way}`, async () => {
        for (const id of [ada, bea]) await writtenShort(id);
        if (photo) {
          const slots = board().slots!.map((slot, index) =>
            index ? { ...slot, wardrobeId: 'coat', wardrobeAuto: true } : { ...slot, wardrobeId: 'custom-garment' }
          );
          saveToolSettings('day', { ...board(), slots, customGarmentImageUrl: '/view/coat.png' });
        }
        await onShort();
        await goneQuiet();
        for (const id of [cid, other, cid]) {
          await open(id);
          await wait(300);
        }
        await open(ada);
        assert.deepEqual(Object.keys(board().parkedDays ?? {}), [bea]);
        await open(bea);
        assert.deepEqual(Object.keys(board().parkedDays ?? {}), [ada]);
      });

  it('a Short put away for her already is never replaced by words alone', async () => {
    for (const id of [cid, ada, bea]) await writtenShort(id);
    await onShort();
    await goneQuiet();
    // An unfinished save: she is open, nobody is named on the board, and her Short is still put away.
    const parkedDays = { ...board().parkedDays };
    const there = held(parkedDays[cid]);
    await leave();
    await saveShared(applyCharacterRecord(getCharacter(cid)!));
    const slots = [{ id: 'morning', label: 'Morning', sceneHints: 'only words' }] as never;
    saveToolSettings('day', { ...board(), slots, stills: [], stillsCharacterId: undefined, shortLink: undefined, parkedDays });
    await openOnCastPage(ada);
    assert.deepEqual(held(board().parkedDays?.[cid]), there);
  });

  it('a picture still rendering on a Short survives a Cast in between', async () => {
    await startOnCid();
    await pickOnShort(bea);
    const rendering = { slotId: 'morning', promptId: 'on-its-way', status: 'queued' } as never;
    await act(async () => short!.updateToolSettings({ stills: [picture(`${bea}-night`), rendering] }));
    await pickOnShort(other);
    await pickOnShort(ada);
    const kept = board().parkedDays?.[bea]?.stills ?? [];
    assert.ok(kept.some(still => still.promptId === 'on-its-way'));
    assert.deepEqual(Object.keys(board().parkedDays ?? {}), [bea]);
  });
});
