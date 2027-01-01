import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CUSTOM_GARMENT_WARDROBE_ID } from '../fitting/outfit-handoff';
import { PARKED_FIELDS, swapDayForCast } from '../day/cast-park';
import { daySlotDefaultLabel } from '../day/planner';
import { mergeSettingsCache, mergeStartupServerSettings } from './merge';
import {
  DEFAULT_MOMENT_LABEL,
  PHOTO_KIT_ID,
  PUT_AWAY_SHORT_FIELDS,
  registerToolRecordRemovalHook,
  withMergedSettingsRecords,
  withMergedToolRecords,
  withOpenCastShort,
  type RemovedToolRecords,
} from './tool-record-merge';

const take = (id: string, at = 1) => ({ id, promptId: id, imageUrl: `/api/gallery/media/${id}`, at });
const scene = (id: string, updatedAt: number, takes: ReturnType<typeof take>[] = [], extra = {}) => ({
  id,
  castId: 'nora',
  name: id,
  slot: { id: 'evening', label: 'Evening' },
  takes,
  createdAt: 1,
  updatedAt,
  ...extra,
});
const ids = (tools: unknown) =>
  ((tools as { scene?: { scenes?: Array<{ id: string }> } }).scene?.scenes ?? []).map(s => s.id);

describe('record lists inside tool settings (R6)', () => {
  it("keeps both devices' new scenes", () => {
    const desk = { scene: { scenes: [scene('a', 10), scene('desk-new', 20)], activeSceneId: 'a' } };
    const phone = { scene: { scenes: [scene('a', 10), scene('phone-new', 30)], activeSceneId: 'phone-new' } };
    const merged = withMergedToolRecords(desk, phone);
    assert.deepEqual(ids(merged), ['a', 'desk-new', 'phone-new']);
    assert.equal(merged.scene.activeSceneId, 'a', "the open scene is this device's");
  });

  it("one scene edited on both: the newer wins, with the other's new takes", () => {
    const older = { scene: { scenes: [scene('a', 10, [take('t1'), take('phone-take', 2)], { name: 'Old name' })] } };
    const newer = {
      scene: { scenes: [scene('a', 20, [take('t1'), take('desk-take', 3)], { name: 'New name', keptTakeId: 'desk-take' })] },
    };
    const merged = withMergedToolRecords(older, newer).scene.scenes[0] as ReturnType<typeof scene> & {
      keptTakeId?: string;
    };
    assert.equal(merged.name, 'New name');
    assert.equal(merged.keptTakeId, 'desk-take');
    assert.deepEqual(
      merged.takes.map(t => t.id),
      ['t1', 'desk-take', 'phone-take']
    );
  });

  // M7 T3: a take rejected on one device stays rejected after the other device's copy merges in.
  it('a take rejected on one device stays rejected, either way round', () => {
    const phone = { scene: { scenes: [scene('a', 10, [take('t1'), take('t2', 2)])] } };
    const desk = {
      scene: {
        scenes: [
          scene('a', 20, [take('t1'), { ...take('t2', 2), review: 'rejected' } as ReturnType<typeof take>]),
        ],
      },
    };
    for (const merged of [withMergedToolRecords(phone, desk), withMergedToolRecords(desk, phone)]) {
      const t2 = (merged.scene.scenes[0]!.takes as Array<{ id: string; review?: string }>).find(
        t => t.id === 't2'
      );
      assert.equal(t2?.review, 'rejected');
    }
  });

  it('a take removed on one device is not brought back by the other', () => {
    const removedHere = {
      scene: { scenes: [scene('a', 20, [take('t1')], { removedTakeIds: ['t2'] })] },
    };
    const stillThere = { scene: { scenes: [scene('a', 10, [take('t1'), take('t2')])] } };
    for (const [first, second] of [
      [removedHere, stillThere],
      [stillThere, removedHere],
    ] as const) {
      const merged = withMergedToolRecords(first, second).scene.scenes[0] as {
        takes: Array<{ id: string }>;
        removedTakeIds?: string[];
      };
      assert.deepEqual(
        merged.takes.map(t => t.id),
        ['t1']
      );
      assert.deepEqual(merged.removedTakeIds, ['t2']);
    }
  });

  // Test film run 1 (2026-12-11): a take landed on the server's copy, then the page saved its
  // older copy, still marking that take as rendering (renderingTakeIds). The merge kept the take
  // and the mark, so the server animate opened the kept take as "running", with no still.
  it("a stale copy's rendering mark does not come back on a take that has landed", () => {
    const landed = {
      scene: { scenes: [scene('a', 10, [take('t1')], { keptTakeId: 't1' })] },
    };
    const stalePage = {
      scene: {
        scenes: [scene('a', 20, [], { renderingTakeIds: ['t1', 't-next'], checkingTakeIds: ['t1'] })],
      },
    };
    for (const [first, second] of [
      [stalePage, landed],
      [landed, stalePage],
    ] as const) {
      const merged = withMergedToolRecords(first, second).scene.scenes[0] as {
        takes: Array<{ id: string }>;
        renderingTakeIds?: string[];
        checkingTakeIds?: string[];
      };
      assert.deepEqual(
        merged.takes.map(t => t.id),
        ['t1']
      );
      // The take still rendering elsewhere keeps its mark; the landed one loses it.
      assert.deepEqual(merged.renderingTakeIds, ['t-next']);
      assert.equal(merged.checkingTakeIds, undefined);
    }
  });

  it('a deleted scene stays deleted, unless it was saved after the deletion', () => {
    const deletedHere = { scene: { scenes: [scene('keep', 5)], removedSceneAt: { gone: 50, back: 50 } } };
    const other = { scene: { scenes: [scene('keep', 5), scene('gone', 40), scene('back', 60)] } };
    const merged = withMergedToolRecords(other, deletedHere);
    assert.deepEqual(ids(merged), ['keep', 'back']);
    assert.deepEqual((merged.scene as { removedSceneAt?: unknown }).removedSceneAt, { gone: 50, back: 50 });
  });

  it('leaves other tools, and tools with no such list, as they are', () => {
    const day = { slots: [{ id: 'morning' }] };
    const primary = { day, cut: { extras: [] } };
    assert.equal(withMergedToolRecords(primary, { day: { slots: [] } }), primary);
    const merged = withMergedToolRecords(primary, { scene: { scenes: [scene('a', 1)] } });
    assert.equal(merged.day, day);
    assert.deepEqual(ids(merged), ['a']);
    assert.equal(withMergedToolRecords(undefined, { scene: {} }), undefined);
  });

  it("the startup pull keeps the server's scenes from another device (the push no longer drops them)", () => {
    const before = { shared: {}, tools: { scene: { scenes: [scene('a', 10)] } } };
    const server = { shared: {}, tools: { scene: { scenes: [scene('a', 10), scene('other-device', 30)] } } };
    const merged = mergeStartupServerSettings(before, before, server);
    assert.deepEqual(ids(merged.tools), ['a', 'other-device']);

    const local = { updatedAt: 100, shared: {}, tools: { scene: { scenes: [scene('a', 10), scene('mine', 90)] } } };
    const viaMerge = mergeSettingsCache(local, { ...server, updatedAt: 50 });
    assert.deepEqual(ids(viaMerge.tools), ['a', 'mine', 'other-device']);
  });

  it("a push to the server keeps the scenes the server has from another device", () => {
    const stored = { shared: {}, tools: { scene: { scenes: [scene('phone-new', 30)] } } };
    const push = { updatedAt: 99, shared: { x: 1 }, tools: { scene: { scenes: [scene('desk-new', 40)] } } };
    const saved = withMergedSettingsRecords(push, stored);
    assert.deepEqual(ids(saved.tools), ['desk-new', 'phone-new']);
    assert.deepEqual(saved.shared, { x: 1 });
    assert.equal(withMergedSettingsRecords(push, null), push, 'nothing stored yet');
  });
});

describe('a merge tells its removal hooks what a delete took out', () => {
  it('passes each dropped record’s newest copy, and nothing when nothing was dropped', () => {
    const seen: RemovedToolRecords[][] = [];
    registerToolRecordRemovalHook((tools, removed) => {
      seen.push(removed.map(entry => ({ ...entry })));
      return { ...tools, marked: true };
    });
    const here = { scene: { scenes: [scene('a', 5), scene('b', 5)] } };
    const there = { scene: { scenes: [scene('a', 5)], removedSceneAt: { b: 9 } } };
    const merged = withMergedToolRecords(here, there) as Record<string, unknown>;
    assert.equal(merged.marked, true);
    assert.deepEqual(
      seen.at(-1)!.map(entry => [entry.tool, entry.field, entry.records.map(record => record.id)]),
      [['scene', 'scenes', ['b']]]
    );
    // A record saved after the delete stays, and isn't reported.
    const count = seen.length;
    const later = { scene: { scenes: [scene('a', 5), scene('b', 12)] } };
    const kept = withMergedToolRecords(later, there) as Record<string, unknown>;
    assert.equal(kept.marked, undefined);
    assert.equal(seen.length, count);
  });
});

describe("Shorts of different Casts in two copies of the settings", () => {
  const slots = (said: string) => [{ id: 'morning', label: 'Morning', sceneHints: said }];
  const pictures = (cast: string) => ({
    stills: [{ slotId: 'morning', imageUrl: `/${cast}.png` }],
    stillsCharacterId: cast,
  });
  const away = (said: string, at = 5) => ({ slots: slots(said), at });
  type Day = { slots?: unknown; parkedDays?: Record<string, { at: number; shortLink?: unknown }> };
  const joined = (mine: object, theirs: object, openCast = '') =>
    withMergedToolRecords({ day: mine }, { day: theirs }, openCast).day as Day;

  it('puts away exactly what a Cast change does', () => {
    // Every field asked for is there, so the put-away Short names all of them.
    const known: Record<string, unknown> = {
      parkedDays: undefined,
      slots: slots('tea'),
      shortLink: { castId: 'mia', scriptId: 's' },
      ...pictures('mia'),
    };
    const day = new Proxy(known, {
      get: (target, key) => (key in target ? target[key as string] : 'set'),
    });
    const { at: _at, ...entry } = swapDayForCast(day as never, 'mia', 'nora').parkedDays!.mia!;
    assert.deepEqual(Object.keys(entry).sort(), [...PUT_AWAY_SHORT_FIELDS].sort());
    assert.deepEqual([...PUT_AWAY_SHORT_FIELDS], [...PARKED_FIELDS]);
  });

  it("adds the other side's put-away Shorts and its open one", () => {
    const mine = { slots: slots('nora'), ...pictures('nora'), parkedDays: { rosa: away('rosa') } };
    const link = { castId: 'mia', scriptId: 's' };
    const theirs = {
      slots: slots('mia'),
      ...pictures('mia'),
      shortLink: link,
      parkedDays: { ivy: away('ivy') },
    };
    const day = joined(mine, theirs);
    assert.equal(day.slots, mine.slots);
    assert.deepEqual(day.parkedDays, {
      rosa: away('rosa'),
      ivy: away('ivy'),
      mia: { at: 0, slots: theirs.slots, stills: theirs.stills, shortLink: link },
    });
  });

  it('a Cast with a Short on both sides keeps this side’s, open or put away', () => {
    const mine = { slots: slots('mia'), ...pictures('mia'), parkedDays: { nora: away('nora') } };
    const theirs = {
      slots: slots('older nora'),
      ...pictures('nora'),
      parkedDays: { mia: away('older mia') },
    };
    assert.equal(joined(mine, theirs), mine);
  });

  it('words alone are the open Cast’s: no second Short of hers is added', () => {
    const mine = { slots: slots('typed') };
    assert.equal(joined(mine, { parkedDays: { mia: away('older') } }, 'mia'), mine);
    const push = { shared: { activeCharacterId: 'mia' }, tools: { day: mine } };
    const stored = { tools: { day: { parkedDays: { mia: away('older') } } } };
    assert.equal(withMergedSettingsRecords(push, stored).tools.day, mine);
  });

  it('a script of another Cast doesn’t go with a Short', () => {
    const theirs = { ...pictures('mia'), shortLink: { castId: 'nora', scriptId: 's' } };
    const { mia } = joined({}, theirs).parkedDays ?? {};
    assert.ok(mia);
    assert.equal(mia.shortLink, undefined);
  });

  it('a save without Short’s settings keeps every Short the server has', () => {
    const day = { slots: slots('mia'), ...pictures('mia'), parkedDays: { nora: away('nora') } };
    const saved = withMergedSettingsRecords(
      { shared: { activeCharacterId: 'nora' }, tools: { outfit: { mode: 'new' } } },
      { tools: { day, outfit: { mode: 'old' } } }
    );
    assert.deepEqual(saved.tools, { outfit: { mode: 'new' }, day });
  });

  it('a Short emptied on this side stays empty: only a side that says nothing takes the other’s', () => {
    const link = { castId: 'mia', scriptId: 's' };
    const theirs = { slots: slots('mia'), ...pictures('mia'), shortLink: link };
    const emptied = { slots: slots(''), stills: [], shortLink: link };
    assert.equal(joined(emptied, theirs, 'mia'), emptied);
    // One that no longer says whose it is stays empty too; the old Short is put away beside it.
    const cleared = joined({ slots: [], stills: [] }, theirs, 'mia');
    assert.deepEqual(cleared.slots, []);
    assert.deepEqual(Object.keys(cleared.parkedDays ?? {}), ['mia']);
  });

  it('a Short with a script emptied while its Cast is open doesn’t come back', () => {
    const theirs = { slots: slots('mia'), ...pictures('mia'), parkedDays: { nora: away('nora') } };
    const emptied = { slots: [], stills: [], shortLinkedFor: ['mia'] };
    const day = joined(emptied, theirs, 'mia');
    assert.deepEqual(day.slots, []);
    assert.deepEqual(Object.keys(day.parkedDays ?? {}), ['nora']);
    // Not hers: she was opened here with the last Cast's cards, and her Short is on the other side.
    const left = { slots: slots('ivy'), shortLinkedFor: ['mia'], parkedDays: { ivy: away('ivy') } };
    assert.deepEqual(Object.keys(joined(left, theirs, 'mia').parkedDays ?? {}).sort(), ['ivy', 'mia', 'nora']);
  });

  it('that a Short once had its script comes with it, for the Casts added', () => {
    const mine = { slots: slots('ivy'), ...pictures('ivy'), shortLinkedFor: ['ivy'] };
    const theirs = { ...pictures('mia'), shortLinkedFor: ['mia', 'rosa'] };
    const day = joined(mine, theirs) as { shortLinkedFor?: string[] };
    assert.deepEqual(day.shortLinkedFor, ['ivy', 'mia']);
  });

  it('an empty board, or words that don’t say whose they are, aren’t put away', () => {
    const mine = { slots: slots('nora'), ...pictures('nora') };
    assert.equal(joined(mine, { slots: slots(''), stills: [], stillsCharacterId: 'mia' }), mine);
    assert.equal(joined(mine, { slots: slots('nobody’s') }), mine);
  });
});

describe('whose moments the open board holds', () => {
  const left = { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours tea' };
  const hers = { at: 1, slots: [{ id: 'morning', sceneHints: 'reads' }], stills: [{ slotId: 'morning' }] };
  /** Nora is open; Mia's Short is put away, and her moments are still on the board, with `set`. */
  const board = (set: object, away: object = {}) => ({
    day: { slots: [{ ...left, ...set }], parkedDays: { mia: { at: 1, slots: [left] }, ...away } },
  });
  const SET: Array<[string, object]> = [
    ['a line', { line: 'Hello.' }],
    ['a reply', { replyLine: 'Hi.' }],
    ["the partner's line", { partnerLine: 'Come in.' }],
    ['narration', { narration: 'It was late.' }],
    ['a pose', { poseLayout: 'sit' }],
    ['a pose photo', { posePhoto: { joints: [] } }],
    ['a camera', { poseCamera: 'low' }],
    ['which side they stand on', { poseLead: 'left' }],
    ['where they look', { poseLook: 'camera' }],
    ['light', { lighting: 'candle' }],
    ['a time of day', { timeOfDay: 'night' }],
    ['a look', { lookId: 'look-2' }],
    ['a third person', { thirdCastId: 'ivy' }],
    ['an outfit picked by hand', { wardrobeId: 'coat', outfitByHand: true }],
    ['a field a later version adds', { somethingNew: 1 }],
    ['a name of its own', { label: 'The market' }],
    ['the clothing photo’s kit', { wardrobeId: CUSTOM_GARMENT_WARDROBE_ID }],
  ];
  for (const [what, set] of SET) {
    it(`${what} set on them: the board stays at a start, and she counts as having one on the server`, () => {
      const here = board(set, { nora: hers });
      assert.equal(withOpenCastShort(here, 'nora'), here);
      const saved = withMergedToolRecords(board(set), { day: { parkedDays: { nora: hers } } }, 'nora');
      assert.deepEqual(saved.day.slots, board(set).day.slots);
      assert.deepEqual(Object.keys(saved.day.parkedDays), ['mia']);
    });
  }

  for (const [what, set] of [
    ['nothing', {}],
    ['an outfit the app picked', { wardrobeId: 'coat', wardrobeAuto: true }],
  ] as const) {
    it(`${what} set on them: her Short goes on the board, and the server keeps it`, () => {
      const { day } = withOpenCastShort(board(set, { nora: hers }), 'nora') as {
        day: { stillsCharacterId?: string; slots: unknown; parkedDays: object };
      };
      assert.equal(day.stillsCharacterId, 'nora');
      assert.deepEqual(day.slots, hers.slots);
      assert.deepEqual(Object.keys(day.parkedDays), ['mia']);
      const saved = withMergedToolRecords(board(set), { day: { parkedDays: { nora: hers } } }, 'nora');
      assert.deepEqual(saved.day.parkedDays, { mia: { at: 1, slots: [left] }, nora: hers });
    });
  }

  it('cards as a Cast change leaves them, without the clothing photo’s kit: still only left over', () => {
    const mias = [{ ...left, wardrobeId: CUSTOM_GARMENT_WARDROBE_ID, wardrobeAuto: true }];
    const byHand = [{ ...left, wardrobeId: CUSTOM_GARMENT_WARDROBE_ID }];
    for (const cards of [mias, byHand]) {
      const day = { slots: cards, stills: [], dayEvent: undefined, customGarmentImageUrl: '/coat.png' };
      const changed = { ...day, ...swapDayForCast(day as never, 'mia', 'nora') };
      assert.ok(changed.parkedDays?.mia);
      const here = { day: { ...changed, parkedDays: { ...changed.parkedDays, nora: hers } } };
      assert.deepEqual((withOpenCastShort(here as object, 'nora') as typeof here).day.slots, hers.slots);
    }
  });

  it('an event picked on an otherwise empty board: it stays', () => {
    const here = { day: { slots: [], dayEvent: { id: 'picnic' }, parkedDays: { nora: hers } } };
    assert.equal(withOpenCastShort(here, 'nora'), here);
  });

  it('knows the app’s own names of moments and the clothing photo’s kit', () => {
    assert.equal(PHOTO_KIT_ID, CUSTOM_GARMENT_WARDROBE_ID);
    for (const part of ['morning', 'afternoon', 'evening', 'night'])
      for (const nth of ['', '-2', '-3', '-12'])
        assert.match(daySlotDefaultLabel(part + nth), DEFAULT_MOMENT_LABEL);
  });

  it('only a pose set on an otherwise empty board: it stays', () => {
    const here = { day: { slots: [{ id: 'morning', poseLayout: 'sit' }], parkedDays: { nora: hers } } };
    assert.equal(withOpenCastShort(here, 'nora'), here);
  });
});
