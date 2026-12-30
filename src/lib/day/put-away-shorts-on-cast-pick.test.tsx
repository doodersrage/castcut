/**
 * Another Cast picked while Short stays open: every other Cast's put-away Short stays as it is
 * saved now (a take that landed in it, another tab's change), and the one opened comes back whole.
 * With the real Short page, the app's own watcher and real waits.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { act } from 'react';
import { flushSync } from 'react-dom';
import { applyCharacterRecord, applyCharacterRecordFresh, getCharacter } from '../character/os';
import type { ParkedDay } from './cast-park';
import { loadSettingsCache, saveToolSettings } from '../settings/cache';
import { loadSceneScriptStore } from './scene-script-store-client';
import { castId, leave, short, pictured, wait, onShort, board, saveShared, pickOnShort, made, picture, writtenShort, picturesIn, openAndWhole, putAwayWhole, savedElsewhere, takeLands, withLate, reload, SETTLED, countSaves, openOnBea, typed, type, ada, bea, cid, withTheApp } from './__tests__/cast-pick-test-helper';

describe('a Cast picked on Short', () => {
  withTheApp();

  for (const notify of [true, false])
    for (const at of [300, 2500])
      for (const then of [1000, 4000])
        for (const next of ['hers', 'a third'] as const)
          it(`a take saved in Bea’s ${at} ms after Ada is picked, ${notify ? 'announced as the app-wide writer’s saves are' : 'quietly'}, ${next} picked ${then} ms later`, async () => {
            await openOnBea();
            await pickOnShort(ada);
            openAndWhole(ada, 'picked');
            await wait(at);
            await takeLands(bea, notify);
            await wait(then);
            openAndWhole(ada, 'after the take');
            await pickOnShort(next === 'hers' ? bea : cid);
            const check = (when: string) => {
              if (next === 'hers') openAndWhole(bea, when, withLate(bea));
              else {
                openAndWhole(cid, when);
                putAwayWhole(bea, when, withLate(bea));
              }
              putAwayWhole(ada, when);
            };
            check('at once');
            await wait(SETTLED);
            check('later');
            await reload();
            check('after a reload');
          });

  for (const left of [true, false])
    for (const opened of [true, false])
      it(`a take for a Cast nobody touched; the one left has ${left ? 'a' : 'no'} picture, the one opened has ${opened ? 'one' : 'none'}`, async () => {
        await openOnBea({ [bea]: left, [ada]: opened, [cid]: false });
        await takeLands(cid);
        await wait(300);
        await pickOnShort(ada);
        const check = (when: string) => {
          openAndWhole(ada, when);
          putAwayWhole(bea, when);
          putAwayWhole(cid, when, withLate(cid));
        };
        check('at once');
        await wait(SETTLED);
        check('later');
        await pickOnShort(bea);
        openAndWhole(bea, 'opened again');
        putAwayWhole(ada, 'Bea opened again');
        putAwayWhole(cid, 'Bea opened again', withLate(cid));
        await reload();
        openAndWhole(bea, 'after a reload');
        await pickOnShort(cid);
        openAndWhole(cid, 'opened at last', withLate(cid));
      });

  it('saved by another tab for the Cast being opened: that opens, not the page’s older copy', async () => {
    await openOnBea();
    await savedElsewhere(parked => {
      const stills = [...parked[ada]!.stills!, picture('late', 'morning')];
      return { ...parked, [ada]: { ...parked[ada]!, dayMood: 'romantic' as never, stills } };
    });
    await wait(300);
    await pickOnShort(ada);
    for (const when of ['at once', 'later']) {
      openAndWhole(ada, when, withLate(ada));
      assert.deepEqual([board().dayMood, short!.toolSettings.dayMood], ['romantic', 'romantic']);
      await wait(SETTLED);
    }
    putAwayWhole(bea, 'later');
    putAwayWhole(cid, 'later');
  });

  it('a Short that was removed stays removed', async () => {
    await openOnBea();
    await pickOnShort(ada);
    await wait(300);
    await savedElsewhere(parked => {
      delete parked[bea];
      return parked;
    });
    await wait(300);
    await pickOnShort(cid);
    const check = (when: string) => {
      openAndWhole(cid, when);
      putAwayWhole(ada, when);
      assert.equal(board().parkedDays?.[bea], undefined, when);
    };
    check('at once');
    await wait(SETTLED);
    check('later');
    await reload();
    check('after a reload');
  });

  for (const hasOne of [true, false])
    it(`older data, ${hasOne ? 'Ada’s Short put away' : 'no Short of Ada’s'}: Short opens for her with Bea’s board still open`, async () => {
      for (const id of [cid, bea]) await writtenShort(id);
      if (hasOne) await writtenShort(ada);
      else await saveShared(applyCharacterRecord(getCharacter(ada)!));
      const { parkedDays, ...open } = board();
      const { [bea]: hers, ...rest } = parkedDays!;
      saveToolSettings('day', {
        ...open,
        ...hers,
        stillsCharacterId: bea,
        parkedDays: hasOne ? { ...rest, [ada]: { ...open, at: 1 } as ParkedDay } : rest,
      });
      await onShort();
      const check = (when: string) => {
        if (hasOne) openAndWhole(ada, when);
        else assert.deepEqual([board().stills, short!.stills].map(picturesIn), [[], []], when);
        putAwayWhole(bea, when);
        putAwayWhole(cid, when);
      };
      check('at once');
      await wait(SETTLED);
      check('later');
      await reload();
      check('after a reload');
    });

  it('only the plate is another Cast’s as Short opens: it goes, the board and its pictures stay', async () => {
    for (const id of [cid, ada, bea]) await writtenShort(id);
    const plate = { plateImageUrl: '/view/plate.png', plateImageFilename: 'plate.png' };
    saveToolSettings('day', { ...board(), ...plate, plateCharacterId: ada });
    await onShort();
    await wait(SETTLED);
    openAndWhole(bea, 'later');
    putAwayWhole(ada, 'later');
    putAwayWhole(cid, 'later');
    for (const day of [board(), short!.toolSettings])
      assert.deepEqual([day.plateImageUrl, day.plateImageFilename], [undefined, undefined]);
  });

  for (const stored of ['before', 'after'] as const)
    for (const hasPicture of [true, false])
      it(`the pick is saved ${stored} the page is drawn, ${hasPicture ? 'the opened Short has a picture' : 'the opened one has none'}: never Bea’s pictures as Ada’s`, async () => {
        await openOnBea({ [ada]: hasPicture });
        pictured.length = 0;
        const record = getCharacter(ada)!;
        if (stored === 'before') await saveShared(applyCharacterRecord(record));
        else {
          await act(async () => {
            flushSync(() => short!.updateShared(applyCharacterRecordFresh(record)));
            assert.equal(loadSettingsCache().shared.activeCharacterId, bea, 'not saved yet');
            assert.ok(pictured.some(({ open }) => open === ada), 'drawn already');
          });
        }
        await wait();
        openAndWhole(ada, 'at once');
        await wait(SETTLED);
        openAndWhole(ada, 'later');
        putAwayWhole(bea, 'later');
        const under = pictured.filter(({ open }) => open === ada).flatMap(({ kept }) => kept);
        assert.deepEqual([...new Set(under)], made.get(ada)!.pictures);
      });

  for (const gap of [200, 0])
    it(`two picked ${gap} ms apart: the last one opens, nobody’s Short is emptied`, async () => {
      await openOnBea();
      const pick = (id: string) =>
        short!.updateShared(applyCharacterRecordFresh(getCharacter(id)!));
      if (gap) {
        await act(async () => pick(ada));
        await wait(gap);
        await act(async () => pick(cid));
      } else
        await act(async () => {
          flushSync(() => pick(ada));
          flushSync(() => pick(cid));
        });
      await wait();
      const check = (when: string) => {
        openAndWhole(cid, when);
        putAwayWhole(ada, when);
        putAwayWhole(bea, when);
      };
      check('at once');
      await wait(SETTLED);
      check('later');
      await reload();
      check('after a reload');
    });

  for (const how of ['at once', 'in the same moment', 'in the same moment, a Cast with a LoRA'])
    for (const hasPicture of [true, false])
      it(`words typed on a Short with ${hasPicture ? 'a' : 'no'} picture, another Cast picked ${how}: they stay with their Cast`, async () => {
        await openOnBea({ [bea]: hasPicture });
        const loras = how.endsWith('LoRA') ? { loraLibraryIds: ['made-up-lora'] } : {};
        const record = { ...getCharacter(ada)!, ...loras };
        const pick = () => short!.updateShared(applyCharacterRecordFresh(record));
        if (how === 'at once') {
          await act(async () => type());
          await act(async () => pick());
        } else
          await act(async () => {
            type();
            pick();
          });
        await wait();
        const check = (when: string) => {
          openAndWhole(ada, when);
          putAwayWhole(bea, when, typed(bea));
        };
        check('at once');
        await wait(SETTLED);
        check('later');
        await pickOnShort(bea);
        openAndWhole(bea, 'opened again', typed(bea));
        putAwayWhole(ada, 'Bea opened again');
      });

  it('after the last change with Short open, saving comes to an end', async () => {
    await openOnBea();
    await wait(SETTLED);
    const saves = countSaves();
    try {
      await act(async () => type());
      await wait(2 * SETTLED);
      const settled = saves.now();
      assert.ok(settled.saves > 0, 'the change was saved');
      await wait(3 * SETTLED);
      const end = saves.now();
      assert.equal(end.saves, settled.saves, 'no more saves');
      assert.ok(end.notes <= 3, `the sync’s note written ${end.notes} times`);
    } finally {
      saves.stop();
    }
  });

  it('words typed right after the pick are the opened Cast’s', async () => {
    await openOnBea();
    await pickOnShort(ada);
    await act(async () => type());
    await wait(SETTLED);
    openAndWhole(ada, 'typed', typed(ada));
    putAwayWhole(bea, 'typed');
    await pickOnShort(bea);
    openAndWhole(bea, 'opened again');
    putAwayWhole(ada, 'Bea opened again', typed(ada));
  });

  /** She has no Short. */
  const dee = castId(0);
  const scriptOf = (id: string) =>
    JSON.stringify(loadSceneScriptStore().scripts.filter(entry => entry.castId === id));
  /** From now on: whether Bea's script was sent to the server. */
  function watchBeasScript() {
    const { fetch } = globalThis;
    let sent = 0;
    globalThis.fetch = (input, init) => {
      if (String(input).includes('/api/scene-scripts') && String(init?.body).includes(made.get(bea)!.script))
        sent += 1;
      return fetch(input, init);
    };
    return { sent: () => sent, stop: () => void (globalThis.fetch = fetch) };
  }
  /** Away from Short: the first card's words. */
  const typeElsewhere = () =>
    act(async () => {
      const slots = board().slots!.map((slot, index) =>
        index ? slot : { ...slot, sceneHints: 'typed last' }
      );
      saveToolSettings('day', { ...board(), slots });
    });
  const openElsewhere = async (id: string | undefined) => {
    await leave();
    const none = { activeCharacterId: undefined, activeLookId: undefined };
    await saveShared(id ? applyCharacterRecord(getCharacter(id)!) : none);
    await wait();
  };

  for (const on of ['Short', 'the Cast page'])
    for (const hasPicture of [true, false])
      it(`a Cast without a Short picked on ${on}, Bea’s has ${hasPicture ? 'a' : 'no'} picture: Bea’s script isn’t linked, changed or sent`, async () => {
        await openOnBea({ [bea]: hasPicture });
        const script = scriptOf(bea);
        const watch = watchBeasScript();
        try {
          if (on === 'Short') await pickOnShort(dee);
          else await openElsewhere(dee);
          assert.equal(board().shortLink, undefined);
          putAwayWhole(bea, 'at once');
          if (on === 'Short') await act(async () => type());
          else await typeElsewhere();
          await wait(2 * SETTLED);
          assert.equal(board().slots?.[0]?.sceneHints, 'typed last');
          assert.notEqual(board().shortLink?.castId, bea);
          assert.equal(scriptOf(bea) === script, true, 'Bea’s script is as it was');
          assert.equal(watch.sent(), 0);
          putAwayWhole(bea, 'later');
        } finally {
          watch.stop();
        }
      });

  for (const open of [dee, undefined])
    it(`Bea’s link left on the board by an earlier version, ${open ? 'a Cast without a Short' : 'no Cast'} open: what is typed doesn’t go into Bea’s script`, async () => {
      await openOnBea();
      const { shortLink } = board();
      const script = scriptOf(bea);
      await openElsewhere(open);
      saveToolSettings('day', { ...board(), shortLink });
      const watch = watchBeasScript();
      try {
        await typeElsewhere();
        await wait(2 * SETTLED);
        assert.equal(board().slots?.[0]?.sceneHints, 'typed last');
        assert.equal(scriptOf(bea) === script, true, 'Bea’s script is as it was');
        assert.equal(watch.sent(), 0);
        putAwayWhole(bea, 'later');
      } finally {
        watch.stop();
      }
    });
});
