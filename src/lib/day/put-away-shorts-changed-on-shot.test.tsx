/**
 * Another Cast picked on Short: what was changed on the cards and on the Shots of the one put away
 * is still there when it's opened again, and a link's clothes go to the opened one. The set-up is in
 * __tests__/cast-pick-test-helper.tsx.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { act, createElement, useEffect } from 'react';
import { activeLook, applyCharacterRecord, getCharacter, setLookKeptOutfit } from '../character/os';
import { followCastOutfitInSessions } from '../cast/plate-switch';
import { setGalleryCache } from '../gallery/db-store';
import { DEFAULT_FITTING_TOOL_CACHE, DEFAULT_ROLEPLAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import type { DaySlot } from './planner';
import { applySceneScriptsPatch, loadSceneScriptStore } from './scene-script-store-client';
import { loadSettingsCache, loadToolSettings, saveSettingsCache, saveToolSettings } from '../settings/cache';
import { useCachedSettings } from '../../hooks/useCachedSettings';
import { short, wait, leave, visit, onShort, castId, board, saveShared, picked, pickOnShort, made, writtenShort, held, openAndWhole, putAwayWhole, savedElsewhere, reload, goneQuiet, SETTLED, openOnBea, typed, ada, bea, cid, type Short, withTheApp } from './__tests__/cast-pick-test-helper';

describe('a Cast picked on Short, its Shots and links', () => {
  withTheApp();

  // Below, some rows save the pick themselves, without the picker's first call: no look of theirs
  // has an outfit of its own, so it does nothing there.
  const shotOf = (id: string) => {
    const { scenes = [] } = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    const shots = scenes.filter(scene => scene.castId === id && scene.fromDaySlot === 'morning');
    assert.equal(shots.length, 1, 'no other Shot of it');
    return shots[0]!;
  };
  /**
   * Changed on its Shot, and announced to the app. The Shot page and a pick on Short save quietly;
   * announced are the open Short's own writing of a card into its Shot, a late take, and what the
   * writers and imports save (saveToolSettings without `notify: false`).
   */
  const shotChanged = (id: string, fields: Partial<DaySlot>) =>
    act(async () => {
      const tool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      const shot = shotOf(id);
      const next = { ...shot, slot: { ...shot.slot, ...fields }, updatedAt: Date.now() };
      const scenes = tool.scenes!.map(scene => (scene.id === shot.id ? next : scene));
      saveToolSettings('scene', { ...tool, scenes });
    });
  const only = (slot: DaySlot | undefined, fields: Partial<DaySlot>) =>
    Object.fromEntries(Object.keys(fields).map(key => [key, slot?.[key as keyof DaySlot]]));

  /** On the card, on its Shot, and whether both are kept to choose from. */
  const CHANGED: Record<string, [Partial<DaySlot>, Partial<DaySlot>, 'choose' | 'both']> = {
    'the words': [{ sceneHints: 'bea walks' }, { sceneHints: 'bea sleeps' }, 'choose'],
    'the place': [{ location: 'pier' }, { location: 'attic' }, 'choose'],
    'the pose': [{ poseLayout: 'cook' }, { poseLayout: 'selfie' }, 'choose'],
    'the clothes': [{ wardrobeId: 'coat' }, { wardrobeId: 'dress' }, 'choose'],
    'how a line is said': [
      { line: 'Come here.', lineTone: 'whisper' },
      { line: 'Come here.', lineTone: 'excited' },
      'choose',
    ],
    'the light': [{ lighting: 'window' }, { lighting: 'golden' }, 'choose'],
    'the words here, the place and the light there': [
      { sceneHints: 'bea walks' },
      { location: 'attic', lighting: 'golden' },
      'both',
    ],
    'the words here, the pose there': [
      { sceneHints: 'bea walks' },
      { poseLayout: 'selfie' },
      'both',
    ],
    'the words here, the clothes there': [
      { sceneHints: 'bea walks' },
      { wardrobeId: 'dress' },
      'both',
    ],
    'a line, how it is said and its answer here, the words there': [
      { line: 'Come here.', lineTone: 'whisper', replyLine: 'No.' },
      { sceneHints: 'bea sleeps' },
      'both',
    ],
  };
  const WAITS: [number, boolean][] = [
    [1800, false],
    [2500, false],
    [2500, true],
  ];
  for (const [what, [here, there, kept]] of Object.entries(CHANGED))
    for (const [away, third] of WAITS)
      it(`${what} changed on the card and, put away, on its Shot (announced), ${third ? 'a third Cast picked, ' : ''}opened again after ${away} ms: neither is lost`, async () => {
        await openOnBea();
        await act(async () => short!.updateSlot(short!.slots[0]!.id, here));
        await pickOnShort(ada);
        await shotChanged(bea, there);
        await wait(away);
        const check = (when: string) => {
          const { slot, pendingEdit } = shotOf(bea);
          const onShot = kept === 'both' ? { ...here, ...there } : there;
          assert.deepEqual(only(slot, onShot), onShot, `on the Shot, ${when}`);
          if (kept === 'both') assert.equal(pendingEdit, undefined, `nothing to choose, ${when}`);
          else assert.deepEqual(only(pendingEdit?.slot, here), here, `waits, ${when}`);
          return onShot;
        };
        check('put away');
        if (third) {
          await pickOnShort(cid);
          await wait(4000);
          check('a third Cast open');
        }
        await pickOnShort(bea);
        await wait(4000);
        const onShot = check('opened again');
        const card = short!.slots.find(slot => slot.id === 'morning');
        assert.deepEqual(only(card, onShot), onShot, 'on the card');
        putAwayWhole(ada, 'opened again');
        putAwayWhole(cid, 'opened again');
      });

  for (const hasOne of [true, false])
    it(`Bea has no picture yet, Ada ${hasOne ? 'picked' : 'has no Short'}: there is nothing to undo`, async () => {
      for (const id of hasOne ? [cid, ada, bea] : [cid, bea]) await writtenShort(id, id !== bea);
      saveToolSettings('day', { ...board(), stillsCharacterId: undefined });
      await onShort();
      await goneQuiet();
      await act(async () => short!.updateSlot(short!.slots[0]!.id, { sceneHints: 'typed last' }));
      await wait(1500);
      assert.ok(short!.canUndoPlan, 'her own edit can be undone');
      await pickOnShort(ada);
      await wait(1500);
      assert.equal(short!.canUndoPlan, false);
      const before = held({ ...short!.toolSettings, slots: short!.slots, stills: short!.stills });
      await act(async () => short!.undoPlan());
      await wait(300);
      const after = held({ ...short!.toolSettings, slots: short!.slots, stills: short!.stills });
      assert.deepEqual(after, before);
      if (hasOne) openAndWhole(ada, 'after Undo');
      putAwayWhole(bea, 'after Undo', typed(bea));
    });

  it('a picture of Bea’s finishes just as Ada is picked: Ada’s pictures are her own', async () => {
    await openOnBea();
    const running = { slotId: 'morning', promptId: 'bea-late', status: 'running' };
    const stills = [...short!.toolSettings.stills!, running] as never;
    await act(async () => short!.updateToolSettings({ stills, stillsCharacterId: bea }));
    await goneQuiet();
    // Finished in the gallery, the page not told yet.
    setGalleryCache([
      {
        id: 'entry-late',
        promptId: 'bea-late',
        prompt: 'x',
        status: 'completed',
        createdAt: Date.now(),
        images: [{ filename: 'late.png', subfolder: '', type: 'output' }],
        imageUrls: ['/late.png'],
      },
    ] as never);
    await pickOnShort(ada);
    const hers = { pictures: ['bea-late', ...made.get(bea)!.pictures] };
    for (const when of ['at once', 'later']) {
      openAndWhole(ada, when);
      putAwayWhole(bea, when, hers);
      await wait(SETTLED);
    }
    await pickOnShort(bea);
    await wait(300);
    openAndWhole(bea, 'opened again', hers);
    const late = short!.stills.find(still => still.promptId === 'bea-late');
    assert.equal(late?.status, 'completed', 'and it is there');
  });

  for (const [typedOn, index] of [
    ['its card', 1],
    ['the other card', 0],
    ['no card', -1],
  ] as const)
    it(`a moment of Bea’s removed on Script while Ada is open, words typed on ${typedOn} just before the pick: it stays removed`, async () => {
      await openOnBea();
      const { script } = made.get(bea)!;
      const source = () => loadSceneScriptStore().scripts.find(one => one.id === script)!.source;
      assert.ok(source().includes('HARBOUR - NIGHT'));
      if (index >= 0)
        await act(async () =>
          short!.updateSlot(short!.slots[index]!.id, {
            sceneHints: 'typed last',
          })
        );
      await pickOnShort(ada);
      await act(async () =>
        applySceneScriptsPatch({
          scripts: loadSceneScriptStore().scripts.map(one =>
            one.id === script
              ? {
                  ...one,
                  source: one.source.slice(0, one.source.indexOf('EXT. HARBOUR - NIGHT')),
                  shots: one.shots?.filter(shot => !shot.sceneId.includes('night')),
                  updatedAt: Date.now() + 1,
                }
              : one
          ),
        })
      );
      assert.ok(!source().includes('HARBOUR - NIGHT'));
      await wait(SETTLED);
      await pickOnShort(bea);
      await wait(5000);
      assert.ok(!source().includes('HARBOUR - NIGHT'), 'not back in the script');
      const card = short!.slots.find(slot => slot.id === 'night');
      assert.equal(card?.sceneHints || '', '', 'its card is empty');
      putAwayWhole(ada, 'Bea opened again');
    });

  describe('Ada’s look has a clothing photo of its own', () => {
    let left: { slots: DaySlot[]; others: string[]; script: string };
    const asSaved = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
    /** Bea's script and her Shots, as saved. */
    const written = () => {
      const { scenes } = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      const { script } = made.get(bea)!;
      const shots = scenes?.filter(scene => scene.fromScript?.scriptId === script);
      return JSON.stringify([loadSceneScriptStore().scripts.find(one => one.id === script), shots]);
    };
    /** Bea’s open on the page, an automatic kit on her first card. */
    const start = async (hasOne: boolean) => {
      const others = hasOne ? [castId(0), cid, ada] : [castId(0), cid];
      for (const id of [...others, bea]) await writtenShort(id);
      const outfit = { customGarmentImageFilename: 'coat.png', customGarmentDescription: 'a coat' };
      setLookKeptOutfit(ada, activeLook(getCharacter(ada)!).id, { outfit });
      await onShort();
      await act(async () =>
        short!.updateSlot(short!.slots[0]!.id, { wardrobeId: 'dress', wardrobeAuto: true })
      );
      await goneQuiet();
      left = { slots: asSaved(board().slots!), others: [castId(0), cid], script: written() };
      assert.equal(left.slots[0]!.wardrobeId, 'dress');
    };
    const hers = (words?: string) =>
      words ? { words: [words, made.get(bea)!.words[1]!] } : undefined;
    const awayAsLeft = (when: string, words?: string) => {
      const [first, ...rest] = left.slots;
      const slots = words ? [{ ...first!, sceneHints: words }, ...rest] : left.slots;
      const away = Object.keys(board().parkedDays ?? {}).sort();
      assert.deepEqual(away, [...left.others, bea].sort(), `each once, ${when}`);
      putAwayWhole(bea, when, hers(words));
      assert.deepEqual(asSaved(board().parkedDays![bea]!.slots), slots, `Bea’s cards, ${when}`);
      for (const id of left.others) putAwayWhole(id, when);
    };
    /**
     * The cards Ada takes over: whole, in her own photo, with no pictures and nothing of Bea's
     * link. Short open for a while makes them a Short of her own, as any board without one.
     */
    const takenOver = (when: string, words?: string) => {
      const day = board();
      const [first] = day.slots!;
      assert.equal(day.customGarmentImageFilename, 'coat.png', when);
      assert.deepEqual([first!.wardrobeId, first!.wardrobeAuto], [undefined, undefined], when);
      const script = day.shortLink?.scriptId;
      if (when.includes('at once')) assert.equal(day.shortLink, undefined, when);
      else if (script) assert.equal(day.shortLink!.castId, ada, when);
      assert.notEqual(script, made.get(bea)!.script, when);
      const expected = { ...made.get(bea)!, ...hers(words), pictures: [], script };
      assert.deepEqual(held(day), expected, `the cards, ${when}`);
      if (!short) return;
      const shown = { ...short.toolSettings, slots: short.slots, stills: short.stills };
      assert.deepEqual(held(shown), expected, `the cards on the page, ${when}`);
      assert.equal(short.slots[0]!.wardrobeId, undefined, `on the page, ${when}`);
    };
    const openedAgain = async (words?: string) => {
      await pickOnShort(bea);
      await wait(SETTLED);
      openAndWhole(bea, 'opened again', hers(words));
      assert.equal(board().slots![0]!.wardrobeId, 'dress');
    };

    it('her Short opens: Bea’s cards stay as she left them', async () => {
      await start(true);
      for (const when of ['at once', 'later']) {
        if (when === 'at once') await pickOnShort(ada);
        else await wait(SETTLED);
        openAndWhole(ada, when);
        assert.equal(board().customGarmentImageFilename, 'coat.png', when);
        awayAsLeft(when);
      }
      await openedAgain();
    });

    it('she has no Short: Bea’s is put away once, as she left it', async () => {
      await start(false);
      // An older copy of hers that's still put away doesn't come back.
      await savedElsewhere(parked => {
        const slots = left.slots.map(slot => ({ ...slot, sceneHints: 'old' }));
        return { ...parked, [bea]: { ...parked[cid]!, slots } };
      });
      await pickOnShort(ada);
      for (const when of ['at once', 'later', 'after a reload']) {
        if (when === 'later') await wait(SETTLED);
        if (when === 'after a reload') await reload();
        awayAsLeft(when);
        takenOver(when);
      }
      await openedAgain();
    });

    for (const before of [0, 300])
      it(`she has no Short, words typed on Bea’s card ${before} ms before the pick: they are Bea’s, once`, async () => {
        await start(false);
        const type = () => short!.updateSlot(left.slots[0]!.id, { sceneHints: 'typed last' });
        if (before) {
          await act(async () => type());
          await wait(before);
        }
        await act(async () => {
          if (!before) type();
          picked(ada, short!.updateShared);
        });
        await wait();
        for (const when of ['at once', 'later']) {
          awayAsLeft(when, 'typed last');
          takenOver(when, 'typed last');
          await wait(SETTLED);
        }
        await openedAgain('typed last');
      });

    for (const tool of ['fitting', 'roleplay'] as const)
      it(`she has no Short, picked on ${tool === 'fitting' ? 'Outfit' : 'Story'} with Short closed: Bea’s Shots and script stay`, async () => {
        await start(false);
        await leave();
        let update: Short['updateShared'] | null = null;
        const defaults =
          tool === 'fitting' ? DEFAULT_FITTING_TOOL_CACHE : DEFAULT_ROLEPLAY_TOOL_CACHE;
        const Page = () => {
          const { updateShared } = useCachedSettings(tool, defaults as never);
          useEffect(() => void (update = updateShared));
          return null;
        };
        await visit(createElement(Page));
        await act(async () => picked(ada, update!));
        await wait();
        for (const when of ['at once', '4 s later']) {
          awayAsLeft(when);
          takenOver(when);
          assert.equal(written(), left.script, when);
          await wait(4000);
        }
        await onShort();
        await wait(300);
        awayAsLeft('on Short');
        takenOver('on Short');
        await openedAgain();
      });

    it('she has no Short and types on a card: she gets one of her own, Undo takes back her words, Bea’s stays', async () => {
      await start(false);
      await pickOnShort(ada);
      await act(async () => short!.updateSlot(short!.slots[0]!.id, { sceneHints: 'hers' }));
      await wait(3000);
      const link = board().shortLink;
      assert.equal(link?.castId, ada);
      assert.notEqual(link?.scriptId, made.get(bea)!.script);
      assert.equal(board().slots![0]!.sceneHints, 'hers');
      awayAsLeft('Ada has her own');
      assert.equal(written(), left.script);
      assert.ok(short!.canUndoPlan, 'her words can be undone');
      await act(async () => short!.undoPlan());
      await wait(300);
      assert.equal(short!.slots[0]!.sceneHints, made.get(bea)!.words[0]);
      await wait(SETTLED);
      assert.equal(board().shortLink?.scriptId, link!.scriptId, 'still her own Short');
      awayAsLeft('after Undo');
      assert.equal(written(), left.script);
      await openedAgain();
    });

    it('the pick is never finished: Bea opens with her own Short, whole', async () => {
      await start(false);
      await act(async () => followCastOutfitInSessions(getCharacter(bea), getCharacter(ada)));
      for (const when of ['at once', 'after a reload']) {
        if (when !== 'at once') await reload();
        openAndWhole(bea, when);
        assert.deepEqual(asSaved(board().slots), left.slots, when);
        const away = Object.keys(board().parkedDays ?? {}).sort();
        assert.deepEqual(away, [...left.others].sort(), when);
        assert.equal(written(), left.script, when);
      }
    });

    for (const owned of [true, false])
      it(`no Cast was open and the board is Ada’s own${owned ? '' : ' by its link alone'}: link and cards stay`, async () => {
        for (const id of [bea, ada]) await writtenShort(id);
        const cards = [{ ...board().slots![0]!, wardrobeId: 'dress', wardrobeAuto: true }];
        const day = {
          ...board(),
          slots: [...cards, ...board().slots!.slice(1)],
          customGarmentImageFilename: 'coat.png',
          stillsCharacterId: owned ? ada : undefined,
        };
        saveToolSettings('day', day);
        const cache = loadSettingsCache();
        const shared = { ...cache.shared, activeCharacterId: undefined };
        saveSettingsCache({ ...cache, shared });
        const { slots, shortLink } = board();
        await saveShared(applyCharacterRecord(getCharacter(ada)!));
        assert.deepEqual([board().slots, board().shortLink], [slots, shortLink]);
        assert.equal(board().slots![0]!.wardrobeId, 'dress');
      });
  });
});
