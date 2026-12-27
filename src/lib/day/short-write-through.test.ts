/**
 * Boards into their shorts (short-write-through.ts): the parked ones too, so a Cast's short
 * catches up whichever page opens first; and never before the short itself is here — written
 * then, saveDayAsShort found no linked script and made a second short of the same moments.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

type Board = Record<string, unknown> & { fp?: string; shortLink?: Record<string, unknown> };
let day: Record<string, unknown> & { parkedDays?: Record<string, Board> } = {};
let open: string | undefined = 'ada';
let scripts: Array<{ id: string; castId: string }> = [];
const saved: Array<Record<string, unknown>> = [];
const shortsWritten: Array<{ castId: string; stillsCharacterId: unknown; slots?: unknown }> = [];

mock.module('../settings/cache', {
  namedExports: {
    loadSettingsCache: () => ({ shared: { activeCharacterId: open } }),
    loadToolSettings: () => day,
    saveToolSettings: (_tool: string, patch: Record<string, unknown>) => {
      day = { ...day, ...patch };
      saved.push(patch);
    },
  },
});
mock.module('../play/settings', {
  namedExports: { DEFAULT_DAY_TOOL_CACHE: {}, DEFAULT_SCENE_TOOL_CACHE: {} },
});
mock.module('./scenes', {
  namedExports: { normalizeSavedScenes: () => [], settleWorking: () => ({ scenes: null }) },
});
mock.module('../character/os', { namedExports: { loadCharacters: () => [] } });
mock.module('./day-as-short', {
  namedExports: {
    dayShortFingerprint: (board: Board) => board.fp ?? '',
    // A slim board's moments, from its short.
    dayMomentsFromShort: (board: Board) =>
      board.slim ? [{ id: 'night', location: 'bathroom', sceneHints: 'runs a bath' }] : null,
    syncedSlotOf: () => undefined,
  },
});
mock.module('./day-board-merge', {
  namedExports: { isSlimSlot: (slot: object | undefined) => Object.keys(slot ?? {}).join() === 'id' },
});
mock.module('./short-cards-removed', { namedExports: { shortCardsOfRemovedScenes: () => null } });
mock.module('./scene-script-store-client', {
  namedExports: { loadSceneScriptStore: () => ({ scripts }) },
});
mock.module('./scene-links', {
  namedExports: {
    saveDayAsShort: (input: { day: Board; castId: string; link: Record<string, unknown> }) => {
      if (input.castId === 'broken') throw new Error('not saved');
      shortsWritten.push({
        castId: input.castId,
        stillsCharacterId: input.day.stillsCharacterId,
        ...(input.day.slim ? { slots: input.day.slots } : {}),
      });
      return { scriptId: input.link.scriptId, link: { ...input.link, fingerprint: input.day.fp } };
    },
  },
});

const parked = (castId: string, fp: string, linkFp: string): Board => ({
  fp,
  shortLink: { castId, scriptId: `short-${castId}`, fingerprint: linkFp },
});

describe('parked boards into their shorts', () => {
  beforeEach(() => {
    saved.length = 0;
    shortsWritten.length = 0;
    scripts = [];
    day = {};
    open = 'ada';
  });

  it('one that can’t be written doesn’t keep the others out, and is reported', async () => {
    const { writeParkedBoardsIntoShorts } = await import('./short-write-through');
    scripts = [
      { id: 'short-broken', castId: 'broken' },
      { id: 'short-bea', castId: 'bea' },
    ];
    day = { parkedDays: { broken: parked('broken', 'new', 'old'), bea: parked('bea', 'new', 'old') } };
    assert.deepEqual(writeParkedBoardsIntoShorts(), [
      { wrote: false, why: 'error', error: 'not saved' },
      { wrote: true, scriptId: 'short-bea' },
    ]);
    assert.equal(day.parkedDays!.bea!.shortLink!.fingerprint, 'new');
    assert.equal(day.parkedDays!.broken!.shortLink!.fingerprint, 'old');
  });

  it('a parked board ahead of its short is written in, as its own Cast’s board', async () => {
    const { writeParkedBoardsIntoShorts } = await import('./short-write-through');
    scripts = [{ id: 'short-bea', castId: 'bea' }];
    day = { parkedDays: { bea: parked('bea', 'new', 'old'), ada: parked('ada', 'same', 'same') } };
    const out = writeParkedBoardsIntoShorts();
    assert.deepEqual(out.map(result => (result.wrote ? 'wrote' : result.why)), ['wrote', 'in step']);
    assert.deepEqual(shortsWritten, [{ castId: 'bea', stillsCharacterId: 'bea' }]);
    // Its link moved on: the next pass finds it in step.
    assert.equal(day.parkedDays!.bea!.shortLink!.fingerprint, 'new');
    assert.equal(day.parkedDays!.ada!.shortLink!.fingerprint, 'same');
  });

  it('a slim parked board: its moments from its short, its own newer still written in', async () => {
    const { writeParkedBoardsIntoShorts } = await import('./short-write-through');
    scripts = [{ id: 'short-bea', castId: 'bea' }];
    day = {
      parkedDays: {
        bea: { ...parked('bea', 'new', 'old'), slim: true, slots: [{ id: 'night' }] },
      },
    };
    assert.deepEqual(writeParkedBoardsIntoShorts().map(result => result.wrote), [true]);
    const moments = [{ id: 'night', location: 'bathroom', sceneHints: 'runs a bath' }];
    assert.deepEqual(shortsWritten[0]!.slots, moments);
    // Kept whole with its new link: the next pass finds it in step, not ahead again.
    assert.deepEqual(day.parkedDays!.bea!.slots, moments);
  });

  it('never before its short is here (no second short of the same moments)', async () => {
    const { writeParkedBoardsIntoShorts } = await import('./short-write-through');
    day = { parkedDays: { bea: parked('bea', 'new', 'old') } };
    const out = writeParkedBoardsIntoShorts();
    assert.deepEqual(out, [{ wrote: false, why: 'short not here' }]);
    assert.equal(shortsWritten.length, 0);
    assert.equal(saved.length, 0);
    // The scripts land: the next pass writes it.
    scripts = [{ id: 'short-bea', castId: 'bea' }];
    assert.deepEqual(writeParkedBoardsIntoShorts().map(result => result.wrote), [true]);
  });

  it('the board on screen waits for its short the same way', async () => {
    const { writeBoardIntoShort } = await import('./short-write-through');
    day = {
      fp: 'new',
      stillsCharacterId: 'ada',
      shortLink: { castId: 'ada', scriptId: 'short-ada', fingerprint: 'old' },
    };
    assert.deepEqual(writeBoardIntoShort(), { wrote: false, why: 'short not here' });
    scripts = [{ id: 'short-ada', castId: 'ada' }];
    assert.equal(writeBoardIntoShort().wrote, true);
  });

  it('a board linked to another Cast’s short than the open one’s is never written into it', async () => {
    const { writeBoardIntoShort } = await import('./short-write-through');
    scripts = [{ id: 'short-ada', castId: 'ada' }];
    for (const stillsCharacterId of [undefined, 'ada']) {
      day = { ...parked('ada', 'new', 'old'), stillsCharacterId };
      for (const other of ['bea', '', undefined]) {
        open = other;
        assert.deepEqual(writeBoardIntoShort(), { wrote: false, why: 'another cast' });
      }
      assert.equal(shortsWritten.length, 0);
      open = 'ada';
      assert.equal(writeBoardIntoShort().wrote, true);
      shortsWritten.length = 0;
    }
  });
});
