import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DayToolCache } from '../play/settings';
import {
  dayAsShort,
  shortKeptTakeCachePatch,
  shortSceneCachePatch,
  shortScriptWithCard,
} from './day-as-short';
import { parseScript } from '../script/parse';
import {
  addScenePatch,
  chooseSceneVersion,
  createScene,
  normalizeSavedScene,
  normalizeScenePendingEdit,
  openScenePatch,
  reconcileWorking,
  sceneRevOf,
  sceneRevised,
  sceneShotFingerprint,
  sceneWorkingPatch,
  settleWorking,
  swapSceneForCast,
  withPendingEdit,
  workingWriteBack,
  type SavedScene,
  type ScenePendingEdit,
  type SceneToolCache,
  type WorkingDecision,
} from './scenes';
import { sceneVersionRows } from './scene-versions';

/**
 * Scene revision design, steps 2 and 3 (2026-12-07). The user's rule for every place a working
 * copy is written back: same revision — the copy is ahead, keep it (the 5f rule); older revision —
 * the copy is stale, keep the Scene; both changed — show both and let me choose, never silently
 * pick. Compared by the shot's fingerprint (a take landing is never an edit), against the copy's
 * base record; old data with no base goes as PR #107 did, and is never a conflict.
 */
const board = {
  stillsCharacterId: 'mara',
  dayLength: 4,
  slots: [
    { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee', line: 'Coffee first.' },
    { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reads in bed' },
  ],
  stills: [{ slotId: 'morning', promptId: 'p-m', imageUrl: '/m.png', status: 'completed' }],
} as unknown as DayToolCache;
const short = dayAsShort({ day: board, castId: 'mara', leadName: 'Mara', now: 1000 })!;
const link = { castId: 'mara', scriptId: short.script.id };
const tied = (scenes: readonly SavedScene[], slotId: string) =>
  scenes.find(scene => scene.fromDaySlot === slotId)!;
// The morning's Scene, as it was when its working copy was put in: two takes, one kept.
const opened: SavedScene = {
  ...tied(short.scenes, 'morning'),
  takes: [
    ...tied(short.scenes, 'morning').takes,
    { id: 'p-2', promptId: 'p-2', imageUrl: '/2.png', at: 2 },
  ],
  rev: 2,
};
const night = tied(short.scenes, 'night');
const withLine = (scene: SavedScene, line: string, now = 3000): SavedScene =>
  sceneRevised(scene, { ...scene, slot: { ...scene.slot, line }, updatedAt: now });
const withTake = (scene: SavedScene): SavedScene =>
  sceneRevised(scene, {
    ...scene,
    takes: [...scene.takes, { id: 'p-9', promptId: 'p-9', imageUrl: '/9.png', at: 9 }],
    updatedAt: 3000,
  });

type Case = {
  name: string;
  /** The Scene as saved now, and the working fields (put in from `opened`, then edited). */
  build: () => { scene: SavedScene; working: Partial<SceneToolCache> };
  decision: WorkingDecision;
  /** The Scene's line after the write-back. */
  line: string | undefined;
  /** The pending edit's line (undefined: none). */
  pending?: string;
};

const put = sceneWorkingPatch(opened);
const typed = (line: string): Partial<SceneToolCache> => ({
  ...put,
  slots: [{ ...opened.slot, line }],
});

const CASES: Case[] = [
  {
    name: 'copy ahead (the Scene unchanged since): recorded',
    build: () => ({ scene: opened, working: typed('Tea first.') }),
    decision: 'record',
    line: 'Tea first.',
  },
  {
    name: 'copy stale (changed elsewhere since, the copy as put in): the Scene kept',
    build: () => ({ scene: withLine(opened, 'Saved elsewhere.'), working: put }),
    decision: 'stale',
    line: 'Saved elsewhere.',
  },
  {
    name: 'both changed: nothing written, the copy waits as the pending edit',
    build: () => ({ scene: withLine(opened, 'Saved elsewhere.'), working: typed('Tea first.') }),
    decision: 'conflict',
    line: 'Saved elsewhere.',
    pending: 'Tea first.',
  },
  {
    name: 'no base (old data), both changed: as before — recorded, never a conflict',
    build: () => {
      const { workingBase: _base, ...old } = typed('Tea first.');
      return { scene: withLine(opened, 'Saved elsewhere.'), working: old };
    },
    decision: 'record',
    line: 'Tea first.',
  },
  {
    name: 'no working slot: nothing of the shot written',
    build: () => {
      const { slots: _slots, ...none } = put;
      return { scene: withLine(opened, 'Saved elsewhere.'), working: none };
    },
    decision: 'none',
    line: 'Saved elsewhere.',
  },
  {
    name: 'downgrade leftovers (a base from a later revision than the Scene has): unknown — as before',
    build: () => {
      // An older release saved it: its revision gone, read as 0; the base says 2.
      const { rev: _rev, ...older } = withLine(opened, 'Saved by an older release.');
      return { scene: older, working: typed('Tea first.') };
    },
    decision: 'record',
    line: 'Tea first.',
  },
  {
    name: 'a base for another Scene: unknown — as before',
    build: () => ({
      scene: withLine(opened, 'Saved elsewhere.'),
      working: { ...typed('Tea first.'), workingBase: { ...put.workingBase!, sceneId: 'other' } },
    }),
    decision: 'record',
    line: 'Tea first.',
  },
  {
    name: 'a take landed between base and save (revision up, shot unchanged), copy edited: recorded',
    build: () => ({ scene: withTake(opened), working: typed('Tea first.') }),
    decision: 'record',
    line: 'Tea first.',
  },
  {
    name: 'a take landed, copy unchanged: nothing of the shot to write',
    build: () => ({ scene: withTake(opened), working: put }),
    decision: 'none',
    line: 'Coffee first.',
  },
];

type Path = {
  name: string;
  /** The morning Scene as the path saves it, and the working fields it writes (if any). */
  run: (cache: SceneToolCache) => { scene: SavedScene; working?: Partial<SceneToolCache> | null };
};

const morningOf = (list: readonly SavedScene[] | null | undefined, cache: SceneToolCache) =>
  tied(list ?? cache.scenes!, 'morning');

const PATHS: Path[] = [
  {
    name: 'the Shot / Script / phone page (workingWriteBack)',
    run: cache => {
      const back = workingWriteBack(tied(cache.scenes!, 'morning'), cache, 5000, { from: 'shot' });
      return { scene: back.scene, working: back.working };
    },
  },
  {
    name: 'settleWorking (prepareRun, Short’s saveDayAsShort)',
    run: cache => {
      const settled = settleWorking(cache, 5000);
      return { scene: morningOf(settled.scenes, cache), working: settled.working };
    },
  },
  {
    name: 'openScenePatch (another Scene opened)',
    run: cache => ({ scene: morningOf(openScenePatch(cache, night.id, 5000)!.scenes, cache) }),
  },
  {
    name: 'addScenePatch (New shot, Open as Shot, Make it a shot)',
    run: cache => {
      const added = createScene({ castId: 'mara', name: 'New', id: 'new', now: 5000 });
      return { scene: morningOf(addScenePatch(cache, added, 5000).scenes, cache) };
    },
  },
  {
    name: 'swapSceneForCast (the Cast changed)',
    run: cache => ({ scene: morningOf(swapSceneForCast(cache, 'zoe', 5000).scenes, cache) }),
  },
  {
    name: 'shortSceneCachePatch (a Short card’s edit into its Scene)',
    run: cache => {
      const edited = {
        ...board,
        slots: board.slots!.map(slot =>
          slot.id === 'night' ? { ...slot, sceneHints: 'falls asleep reading' } : slot
        ),
      } as DayToolCache;
      const patch = shortSceneCachePatch({ cache, day: edited, inStep: board, link, now: 5000 })!;
      assert.equal(tied(patch.scenes, 'night').slot.sceneHints, 'falls asleep reading');
      return { scene: morningOf(patch.scenes, cache), working: patch };
    },
  },
  {
    name: 'shortKeptTakeCachePatch (a take chosen on a Short card)',
    run: cache => {
      const patch = shortKeptTakeCachePatch({ cache, slotId: 'morning', takeId: 'p-2', link, now: 5000 })!;
      const scene = morningOf(patch.scenes, cache);
      assert.equal(scene.keptTakeId, 'p-2');
      return { scene, working: patch };
    },
  },
];

describe('the write-back decision (reconcileWorking)', () => {
  for (const entry of CASES) {
    it(entry.name, () => {
      const { scene, working } = entry.build();
      assert.equal(reconcileWorking(scene, working), entry.decision);
    });
  }

  it('no base, the first time a page sees the Scene open: a differing copy is stale (PR #107)', () => {
    const { workingBase: _base, ...old } = typed('Tea first.');
    assert.equal(reconcileWorking(opened, old, { firstSeen: true }), 'stale');
    assert.equal(reconcileWorking(opened, old), 'record');
    // Even when both changed: never a conflict without a base.
    assert.equal(reconcileWorking(withLine(opened, 'Saved.'), old, { firstSeen: true }), 'stale');
  });

  it('a scene saved with no outfit: the page\'s outfit is no edit of it, and it takes it as before', () => {
    const { outfit: _outfit, ...bare } = opened;
    const { workingBase: _base, ...old } = sceneWorkingPatch(bare);
    const dressed = { ...old, customGarmentDescription: 'a red coat' } as Partial<SceneToolCache>;
    assert.equal(reconcileWorking(bare, dressed), 'none');
    const back = workingWriteBack(bare, dressed, 4000);
    assert.equal(back.decision, 'none');
    assert.equal(back.scene.outfit?.customGarmentDescription, 'a red coat');
  });

  it('a base record is never needed when the copy is the saved shot', () => {
    const { workingBase: _base, ...old } = put;
    assert.equal(reconcileWorking(opened, old), 'none');
    assert.equal(reconcileWorking(opened, put), 'none');
  });
});

describe('every write-back path follows the rule', () => {
  for (const path of PATHS) {
    for (const entry of CASES) {
      it(`${path.name} — ${entry.name}`, () => {
        const { scene, working } = entry.build();
        const scenes = short.scenes.map(other => (other.id === scene.id ? scene : other));
        const cache = { scenes, ...working, activeSceneId: scene.id } as SceneToolCache;
        const out = path.run(cache);
        assert.equal(out.scene.slot.line, entry.line);
        assert.equal(out.scene.pendingEdit?.slot.line, entry.pending);
        if (entry.pending) assert.ok(out.scene.pendingEdit!.at > 0);
        // A take that landed on the Scene before is never lost.
        for (const take of scene.takes) {
          assert.ok(out.scene.takes.some(kept => kept.id === take.id), take.id);
        }
        // A stale card gets the Scene's shot back where the page keeps it open.
        if (entry.decision === 'stale' && out.working?.slots) {
          assert.equal(out.working.slots[0]?.line, entry.line);
        }
        // A conflict leaves the card as it is (still yours to edit).
        if (entry.decision === 'conflict' && out.working && path.name.includes('workingWriteBack')) {
          assert.equal(out.working, null);
        }
      });
    }
  }

  it('a take that landed on the card is filed even when the copy is stale or clashing', () => {
    for (const scene of [withLine(opened, 'Saved elsewhere.')]) {
      for (const working of [put, typed('Tea first.')]) {
        const card = {
          ...working,
          stills: [{ slotId: 'morning', promptId: 'p-new', imageUrl: '/new.png', status: 'completed' }],
        } as Partial<SceneToolCache>;
        const back = workingWriteBack(scene, card, 5000);
        assert.ok(back.scene.takes.some(take => take.id === 'p-new'));
        assert.equal(back.scene.slot.line, 'Saved elsewhere.');
      }
    }
  });

  it('a pending edit is never recorded over or dropped by a later write-back', () => {
    const clashed = workingWriteBack(withLine(opened, 'Saved elsewhere.'), typed('Tea first.'), 5000);
    const waiting = clashed.scene;
    // The page puts the saved shot back (Keep the saved one is the chooser's): an edit then is
    // recorded, and the pending edit stays.
    const later = workingWriteBack(
      waiting,
      { ...sceneWorkingPatch(waiting), slots: [{ ...waiting.slot, line: 'Later edit.' }] },
      6000
    );
    assert.equal(later.decision, 'record');
    assert.equal(later.scene.slot.line, 'Later edit.');
    assert.equal(later.scene.pendingEdit?.slot.line, 'Tea first.');
    // The same clash seen again writes nothing new.
    const again = workingWriteBack(waiting, typed('Tea first.'), 7000);
    assert.equal(again.scene, waiting);
  });
});

describe('a pending edit, place by place (withPendingEdit)', () => {
  const edit = (line: string, from: ScenePendingEdit['from']): ScenePendingEdit => ({
    slot: { ...opened.slot, line },
    baseRev: 2,
    at: 4000,
    from,
  });

  it('the same place’s newer edit replaces its older one', () => {
    const first = withPendingEdit(opened, edit('One.', 'shot'), { now: 5000 }).scene;
    const next = withPendingEdit(first, edit('Two.', 'script'), { now: 6000 }).scene;
    assert.equal(next.pendingEdit?.slot.line, 'Two.');
    assert.ok(sceneRevOf(next) > sceneRevOf(first));
  });

  it('another place’s edit is never written over the waiting one: kept beside it when asked', () => {
    const first = withPendingEdit(opened, edit('Page.', 'shot'), { now: 5000 }).scene;
    const held = withPendingEdit(first, edit('Card.', 'short'), { now: 6000 });
    assert.equal(held.scene, first);
    assert.equal(held.extra, undefined);
    const both = withPendingEdit(first, edit('Card.', 'short'), { now: 6000, keepBoth: true });
    assert.equal(both.scene.pendingEdit?.slot.line, 'Page.');
    assert.equal(both.extra?.slot.line, 'Card.');
    assert.equal(both.extra?.takes.length, 0);
    assert.equal(both.extra?.fromScript, undefined);
  });
});

describe('the pending edit as stored (normalizeScenePendingEdit)', () => {
  it('an old Scene (none) loads exactly as before', () => {
    const loaded = normalizeSavedScene(opened, 5)!;
    assert.equal('pendingEdit' in loaded, false);
  });

  it('keeps a whole one, and cleans or drops a malformed one', () => {
    const edit: ScenePendingEdit = {
      slot: { ...opened.slot, line: 'Tea first.' },
      dayMood: 'vacation',
      outfit: { footwear: 'boots' },
      baseRev: 2,
      at: 4000,
      from: 'phone',
    };
    const loaded = normalizeSavedScene({ ...opened, pendingEdit: edit }, 5)!;
    assert.deepEqual(loaded.pendingEdit, normalizeScenePendingEdit(edit, 5));
    assert.equal(loaded.pendingEdit?.slot.line, 'Tea first.');
    assert.equal(loaded.pendingEdit?.from, 'phone');
    // JSON round trip.
    assert.deepEqual(normalizeSavedScene(JSON.parse(JSON.stringify(loaded)), 5), loaded);
    // Malformed parts read as defaults.
    const cleaned = normalizeScenePendingEdit({ slot: { id: 'evening', line: 'x' }, baseRev: -3, at: 'no', from: 'mars' }, 77)!;
    assert.equal(cleaned.baseRev, 0);
    assert.equal(cleaned.at, 77);
    assert.equal(cleaned.from, 'shot');
    // No shot: nothing to choose.
    for (const bad of [null, 3, 'x', {}, { slot: 'kitchen' }, []]) {
      assert.equal(normalizeScenePendingEdit(bad), undefined, JSON.stringify(bad));
      assert.equal('pendingEdit' in normalizeSavedScene({ ...opened, pendingEdit: bad })!, false);
    }
  });
});

describe('the chooser (chooseSceneVersion)', () => {
  const clash = () => {
    const scene = workingWriteBack(withLine(opened, 'Saved elsewhere.'), typed('Tea first.'), 5000).scene;
    const scenes = short.scenes.map(other => (other.id === scene.id ? scene : other));
    return { scene, cache: { scenes, activeSceneId: scene.id } as SceneToolCache };
  };

  it('Keep this page’s: the pending edit is the shot, one revision on, the card holds it', () => {
    const { scene, cache } = clash();
    const { patch, chosen } = chooseSceneVersion(cache, scene.id, 'page', 6000)!;
    assert.equal(chosen.slot.line, 'Tea first.');
    assert.equal(chosen.pendingEdit, undefined);
    assert.equal(sceneRevOf(chosen), sceneRevOf(scene) + 1);
    assert.equal(tied(patch.scenes, 'morning'), chosen);
    assert.equal(patch.slots?.[0]?.line, 'Tea first.');
    assert.equal(patch.workingBase?.shot, sceneShotFingerprint(chosen));
    // Its takes stay.
    assert.deepEqual(chosen.takes.map(take => take.id), scene.takes.map(take => take.id));
  });

  it('Keep the saved one: the pending edit dropped, the saved shot on the card', () => {
    const { scene, cache } = clash();
    const { patch, chosen } = chooseSceneVersion(cache, scene.id, 'saved', 6000)!;
    assert.equal(chosen.slot.line, 'Saved elsewhere.');
    assert.equal(chosen.pendingEdit, undefined);
    assert.equal(patch.slots?.[0]?.line, 'Saved elsewhere.');
  });

  it('Keep both: the saved one kept, the pending edit a new shot beside it', () => {
    const { scene, cache } = clash();
    const { patch, chosen } = chooseSceneVersion(cache, scene.id, 'both', 6000)!;
    assert.equal(chosen.slot.line, 'Saved elsewhere.');
    assert.equal(patch.scenes.length, cache.scenes!.length + 1);
    const at = patch.scenes.findIndex(entry => entry.id === scene.id);
    const copy = patch.scenes[at + 1]!;
    assert.equal(copy.slot.line, 'Tea first.');
    assert.match(copy.name, /other version/);
    assert.equal(copy.takes.length, 0);
    assert.equal(copy.pendingEdit, undefined);
    assert.notEqual(copy.id, scene.id);
  });

  it('nothing to choose: null; a Scene not open: its shot not put on the card', () => {
    assert.equal(chooseSceneVersion({ scenes: [opened] }, opened.id, 'page'), null);
    const { scene, cache } = clash();
    const closed = chooseSceneVersion({ ...cache, activeSceneId: night.id }, scene.id, 'saved', 6000)!;
    assert.equal(closed.patch.slots, undefined);
  });

  it('shows both versions with the differing fields marked', () => {
    const { scene } = clash();
    const rows = sceneVersionRows(scene, scene.pendingEdit!);
    const line = rows.find(row => row.key === 'line')!;
    assert.deepEqual([line.page, line.saved, line.differs], ['Tea first.', 'Saved elsewhere.', true]);
    assert.equal(rows.find(row => row.key === 'place')!.differs, false);
    assert.deepEqual(
      rows.filter(row => row.differs).map(row => row.key),
      ['line']
    );
  });
});

describe('a Short card against its script (dayAsShort): the same rule', () => {
  const existing = { script: { ...short.script, shots: short.shots }, scenes: short.scenes };
  const scriptLine = (source: string) =>
    parseScript(source)
      .scenes.find(scene => scene.heading === 'INT. KITCHEN - MORNING')!
      .elements.find(element => element.kind === 'dialogue')?.text;

  it('the card’s line only (the script as it took it): the card’s goes in, nothing waits', () => {
    const card = { ...board, slots: board.slots!.map(slot => (slot.id === 'morning' ? { ...slot, line: 'Tea first.' } : slot)) } as DayToolCache;
    const again = dayAsShort({ day: card, castId: 'mara', leadName: 'Mara', now: 2000, existing })!;
    assert.equal(scriptLine(again.script.source), 'Tea first.');
    assert.equal(tied(again.scenes, 'morning').slot.line, 'Tea first.');
    assert.equal(tied(again.scenes, 'morning').pendingEdit, undefined);
  });

  it('the Scene’s line changed elsewhere and the card’s too: no silent card win — both kept', () => {
    // The line edited on Shot (the Scene) since the card last went in, then written on the card.
    const scenes = short.scenes.map(scene =>
      scene.fromDaySlot === 'morning' ? withLine(scene, 'Saved on Shot.') : scene
    );
    const card = { ...board, slots: board.slots!.map(slot => (slot.id === 'morning' ? { ...slot, line: 'Written on the card.' } : slot)) } as DayToolCache;
    const again = dayAsShort({ day: card, castId: 'mara', leadName: 'Mara', now: 2000, existing: { ...existing, scenes }, cardBase: board })!;
    const morning = tied(again.scenes, 'morning');
    assert.equal(morning.slot.line, 'Saved on Shot.');
    assert.equal(morning.pendingEdit?.slot.line, 'Written on the card.');
    assert.equal(morning.pendingEdit?.from, 'short');
    // The script isn't given the card's line either.
    assert.equal(scriptLine(again.script.source), 'Coffee first.');
    // Its takes stay.
    assert.ok(morning.takes.length >= tied(scenes, 'morning').takes.length);
  });

  it('the Scene changed elsewhere, but the card’s base unknown (no in-step board): the card’s goes in, as before', () => {
    const scenes = short.scenes.map(scene =>
      scene.fromDaySlot === 'morning' ? withLine(scene, 'Saved on Shot.') : scene
    );
    const card = { ...board, slots: board.slots!.map(slot => (slot.id === 'morning' ? { ...slot, line: 'Written on the card.' } : slot)) } as DayToolCache;
    const again = dayAsShort({ day: card, castId: 'mara', leadName: 'Mara', now: 2000, existing: { ...existing, scenes } })!;
    assert.equal(tied(again.scenes, 'morning').slot.line, 'Written on the card.');
    assert.equal(tied(again.scenes, 'morning').pendingEdit, undefined);
  });

  it('the card saw the Scene’s change (it is its base now) and wrote over it: the card’s goes in — not a clash', () => {
    const scenes = short.scenes.map(scene =>
      scene.fromDaySlot === 'morning' ? withLine(scene, 'Saved on Shot.') : scene
    );
    const seen = { ...board, slots: board.slots!.map(slot => (slot.id === 'morning' ? { ...slot, line: 'Saved on Shot.' } : slot)) } as DayToolCache;
    const card = { ...board, slots: board.slots!.map(slot => (slot.id === 'morning' ? { ...slot, line: 'Written on the card.' } : slot)) } as DayToolCache;
    const again = dayAsShort({ day: card, castId: 'mara', leadName: 'Mara', now: 2000, existing: { ...existing, scenes }, cardBase: seen })!;
    assert.equal(tied(again.scenes, 'morning').slot.line, 'Written on the card.');
    assert.equal(tied(again.scenes, 'morning').pendingEdit, undefined);
  });

  it('the card and the script (edited on Script since) both changed the beat: the script keeps its own, the card’s waits', () => {
    const edited = short.script.source.replace('pours coffee', 'burns the toast');
    const card = { ...board, slots: board.slots!.map(slot => (slot.id === 'morning' ? { ...slot, sceneHints: 'drinks tea' } : slot)) } as DayToolCache;
    const run = (scriptEditedSince: boolean) =>
      dayAsShort({
        day: card,
        castId: 'mara',
        leadName: 'Mara',
        now: 2000,
        existing: { script: { ...existing.script, source: edited }, scenes: existing.scenes },
        scriptEditedSince,
      })!;
    const clashed = run(true);
    assert.match(clashed.script.source, /burns the toast/);
    assert.doesNotMatch(clashed.script.source, /drinks tea/);
    assert.equal(tied(clashed.scenes, 'morning').pendingEdit?.slot.sceneHints, 'drinks tea');
    assert.equal(tied(clashed.scenes, 'morning').slot.sceneHints, 'pours coffee');
    // Not known to be edited on Script: the card's goes in, as before.
    const before = run(false);
    assert.match(before.script.source, /drinks tea/);
    assert.equal(tied(before.scenes, 'morning').pendingEdit, undefined);
  });

  it('a card edit kept on the chooser goes into the script too (shortScriptWithCard)', () => {
    const scenes = short.scenes.map(scene =>
      scene.fromDaySlot === 'morning' ? withLine(scene, 'Saved on Shot.') : scene
    );
    const card = { ...board, slots: board.slots!.map(slot => (slot.id === 'morning' ? { ...slot, line: 'Written on the card.' } : slot)) } as DayToolCache;
    const again = dayAsShort({ day: card, castId: 'mara', leadName: 'Mara', now: 2000, existing: { ...existing, scenes }, cardBase: board })!;
    const morning = tied(again.scenes, 'morning');
    const { chosen } = chooseSceneVersion({ scenes: again.scenes }, morning.id, 'page', 3000)!;
    assert.equal(chosen.slot.line, 'Written on the card.');
    assert.equal(chosen.shortSynced, undefined);
    const script = { ...again.script, shots: again.shots };
    const written = shortScriptWithCard(script, chosen, 3000)!;
    assert.equal(scriptLine(written.source), 'Written on the card.');
    // The rest of the script as it was.
    assert.ok(written.source.includes('INT. BEDROOM - NIGHT'));
    // Nothing more to write once it says that.
    assert.equal(shortScriptWithCard(written, chosen, 4000), null);
    // The board, read back from the Scene, says it too; the next sync writes nothing new.
    const synced = dayAsShort({
      day: card,
      castId: 'mara',
      leadName: 'Mara',
      now: 4000,
      existing: { script: written, scenes: again.scenes.map(scene => (scene.id === chosen.id ? chosen : scene)) },
    })!;
    assert.equal(scriptLine(synced.script.source), 'Written on the card.');
    assert.equal(tied(synced.scenes, 'morning').pendingEdit, undefined);
  });

  it('an old Scene with no revision is read the same way (the card’s base is the Scene it came from)', () => {
    const scenes = short.scenes.map(scene => {
      if (scene.fromDaySlot !== 'morning') return scene;
      const { rev: _rev, ...old } = withLine(scene, 'Saved on Shot.');
      return old as SavedScene;
    });
    const card = { ...board, slots: board.slots!.map(slot => (slot.id === 'morning' ? { ...slot, line: 'Written on the card.' } : slot)) } as DayToolCache;
    const again = dayAsShort({ day: card, castId: 'mara', leadName: 'Mara', now: 2000, existing: { ...existing, scenes }, cardBase: board })!;
    assert.equal(tied(again.scenes, 'morning').pendingEdit?.slot.line, 'Written on the card.');
  });

});

describe('the Cast set again to the open scene\'s own (a page loading): old copy is stale', () => {
  it('swapSceneForCast to the same Cast with an old differing copy keeps the Scene (PR #107)', () => {
    const { workingBase: _base, ...old } = typed('An old copy.');
    const cache = { ...old, scenes: [opened, night], activeSceneId: opened.id } as SceneToolCache;
    const patch = swapSceneForCast(cache, opened.castId!, 5000);
    const kept = (patch.scenes ?? cache.scenes!).find(scene => scene.id === opened.id)!;
    assert.equal(kept.slot.line, opened.slot.line);
    assert.equal(kept.pendingEdit, undefined);
    // To another Cast: leaving, so as every path — no base, recorded (as before).
    const away = swapSceneForCast(cache, 'someone-else', 5000);
    assert.equal((away.scenes ?? cache.scenes!).find(scene => scene.id === opened.id)!.slot.line, 'An old copy.');
  });
});
