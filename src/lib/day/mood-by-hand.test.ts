/**
 * Which of a Shot's mood fields were set by hand (mood plan step 3a, 2026-12-15): the Shot page's
 * setters record them on the open Shot, and nothing else does — not a new Shot, a script's or a
 * Short's sync. The record is read back clean, kept through a save and a reload, carried by
 * every copy of the Shot, and older saves load with none.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DayToolCache } from '../play/settings';
import { dayAsShort, shortScenesWithBoard } from './day-as-short';
import { newShotMood } from './new-shot-mood';
import { normalizeRunBundle, runBundleSceneOf } from './run-bundle';
import {
  castFileScenes,
  chooseSceneVersion,
  createScene,
  NO_SCENE_PATCH,
  normalizeMoodByHand,
  normalizeSavedScene,
  normalizeSavedScenes,
  normalizeScenePendingEdit,
  openScenePatch,
  parseCastFileScenes,
  placeImportedScenes,
  scenesWithWorking,
  settleWorking,
  withMoodByHand,
  type SavedScene,
  type SceneToolCache,
} from './scenes';

const CAST = 'cast-a';
const slot = { id: 'evening' as const, label: 'Evening', location: 'small kitchen' };

/** The Shot page with one Shot open (Everyday, nothing set by hand). */
function shotPage(extra: Partial<SavedScene> = {}): SceneToolCache {
  const shot = {
    ...createScene({
      castId: CAST,
      id: 'shot-1',
      name: 'Kitchen',
      slot,
      mood: { dayMood: 'everyday' },
      now: 1,
    }),
    ...extra,
  };
  const cache = { scenes: [shot] } as SceneToolCache;
  return { ...cache, ...openScenePatch(cache, shot.id, 2)! } as SceneToolCache;
}

/** A setter's write on the Shot page, as the page's mood bar makes it. */
function set(cache: SceneToolCache, patch: Partial<SceneToolCache>): SceneToolCache {
  return { ...cache, ...withMoodByHand(cache, patch) } as SceneToolCache;
}

/** The open Shot as saved. */
function saved(cache: SceneToolCache, now = 10): SavedScene {
  const scenes = scenesWithWorking(cache, now) ?? cache.scenes ?? [];
  return scenes.find(scene => scene.id === cache.activeSceneId)!;
}

describe('a Shot page mood change records the field as set by hand', () => {
  it('Mood: the working copy and the stored Shot record Mood (with Playful, part of it)', () => {
    const page = set(shotPage(), { dayMood: 'suggestive' });
    assert.deepEqual(page.moodByHand, ['dayMood', 'intimatePlayful']);
    const shot = saved(page);
    assert.equal(shot.dayMood, 'suggestive');
    assert.deepEqual(shot.moodByHand, ['dayMood', 'intimatePlayful']);
  });

  it('per field: Weather alone records Weather alone; People records Mix and Companions', () => {
    assert.deepEqual(set(shotPage(), { dayWeather: 'rain' }).moodByHand, ['dayWeather']);
    assert.deepEqual(
      set(shotPage(), { intimateMix: 'duo', allowCompanions: true }).moodByHand,
      ['intimateMix', 'allowCompanions']
    );
    assert.deepEqual(
      set(shotPage(), { partnerCharacterId: 'cast-b' }).moodByHand,
      ['partnerCharacterId']
    );
  });

  it('adds to what was set before, and keeps it after another save', () => {
    let page = set(shotPage(), { dayWeather: 'rain' });
    // Saved as the page saves it: the Shot, and the working copy's base record moved on.
    const first = settleWorking(page, 10);
    page = { ...page, ...(first.working ?? {}), scenes: first.scenes! } as SceneToolCache;
    page = set(page, { dayMood: 'sport' });
    const shot = saved(page, 20);
    assert.deepEqual(shot.moodByHand, ['dayMood', 'intimatePlayful', 'dayWeather']);
  });

  it('a value set to what it already was, or Mix unset → Mixed, is no change', () => {
    assert.equal(set(shotPage(), { dayMood: 'everyday' }).moodByHand, undefined);
    assert.equal(set(shotPage(), { intimateMix: 'mixed' }).moodByHand, undefined);
    assert.equal(saved(set(shotPage(), { dayMood: 'everyday' })).moodByHand, undefined);
  });

  it('with no Shot open (the Short page, or Shot with none open), nothing is recorded', () => {
    const closed = { ...shotPage(), ...NO_SCENE_PATCH } as SceneToolCache;
    const patch = withMoodByHand(closed, { dayMood: 'sport' });
    assert.deepEqual(patch, { dayMood: 'sport' });
    // Closing the Shot takes its record off the page too.
    assert.equal(closed.moodByHand, undefined);
  });

  it('a Shot opened puts its own record on the page, never the last Shot’s', () => {
    const page = set(shotPage(), { dayWeather: 'rain' });
    const other = createScene({ castId: CAST, id: 'shot-2', name: 'Hall', slot, now: 3 });
    const both = { ...page, scenes: [...(page.scenes ?? []), other] } as SceneToolCache;
    const opened = { ...both, ...openScenePatch(both, 'shot-2', 4)! } as SceneToolCache;
    assert.equal(opened.moodByHand, undefined);
    // The first was saved as it left.
    assert.deepEqual(
      opened.scenes!.find(scene => scene.id === 'shot-1')!.moodByHand,
      ['dayWeather']
    );
    const back = { ...opened, ...openScenePatch(opened, 'shot-1', 5)! } as SceneToolCache;
    assert.deepEqual(back.moodByHand, ['dayWeather']);
  });

  it('a clashing edit waits with its record, and "Keep this page’s" keeps it', () => {
    const page = set(shotPage(), { dayMood: 'suggestive' });
    // The saved Shot changed elsewhere since the page took it.
    const elsewhere = { ...page.scenes![0]!, slot: { ...slot, sceneHints: 'reads by the window' }, rev: 5 };
    const clashing = { ...page, scenes: [elsewhere] } as SceneToolCache;
    const settled = settleWorking(clashing, 10);
    const waiting = settled.scenes!.find(scene => scene.id === 'shot-1')!.pendingEdit;
    assert.ok(waiting, 'the edit waits');
    assert.deepEqual(waiting.moodByHand, ['dayMood', 'intimatePlayful']);
    assert.deepEqual(normalizeScenePendingEdit(waiting)?.moodByHand, ['dayMood', 'intimatePlayful']);
    const kept = chooseSceneVersion({ scenes: settled.scenes! }, 'shot-1', 'page', 20)!;
    assert.equal(kept.chosen.dayMood, 'suggestive');
    assert.deepEqual(kept.chosen.moodByHand, ['dayMood', 'intimatePlayful']);
    // "Keep the saved one": the saved Shot, as it was (nothing set by hand on it).
    const dropped = chooseSceneVersion({ scenes: settled.scenes! }, 'shot-1', 'saved', 20)!;
    assert.equal(dropped.chosen.moodByHand, undefined);
  });
});

describe('creation and sync never mark a field', () => {
  it('a new Shot (createScene with newShotMood: the script’s and its Short’s mood) is unmarked until you change it', () => {
    const shot = createScene({
      castId: CAST,
      name: 'New',
      slot,
      mood: newShotMood({
        scriptMood: 'intimate',
        short: { intimatePlayful: true, intimateMix: 'duo', dayWeather: 'rain', allowCompanions: true },
        people: { partnerCharacterId: 'cast-b', partnerInFrame: true },
      }),
      now: 1,
    });
    assert.equal(shot.dayMood, 'intimate');
    assert.equal(shot.moodByHand, undefined);
    // Opened on the Shot page: still nothing; your Weather change is the one field marked.
    const cache = { scenes: [shot] } as SceneToolCache;
    const page = { ...cache, ...openScenePatch(cache, shot.id, 2)! } as SceneToolCache;
    assert.equal(page.moodByHand, undefined);
    assert.deepEqual(saved(set(page, { dayWeather: 'snow' })).moodByHand, ['dayWeather']);
  });

  const day = {
    stillsCharacterId: CAST,
    dayLength: 2,
    slots: [
      { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
      { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reads in bed' },
    ],
    stills: [],
  } as unknown as DayToolCache;

  it('a Short made, and made again with another mood: unmarked Shots stay unmarked, a marked one keeps its record', () => {
    const first = dayAsShort({ day, castId: CAST, leadName: 'Her', now: 1000 })!;
    assert.ok(first.scenes.every(scene => scene.moodByHand === undefined));
    // The first Shot's Weather changed on the Shot page.
    const opened = { scenes: first.scenes } as SceneToolCache;
    const page = set(
      { ...opened, ...openScenePatch(opened, first.scenes[0]!.id, 1500)! } as SceneToolCache,
      { dayWeather: 'snow' }
    );
    const marked = normalizeSavedScenes(scenesWithWorking(page, 1600));
    const changed = {
      ...day,
      dayMood: 'sport',
      dayWeather: 'rain',
      slots: (day.slots ?? []).map(entry =>
        entry.id === 'night' ? { ...entry, sceneHints: 'falls asleep reading' } : entry
      ),
    } as DayToolCache;
    const again = dayAsShort({
      day: changed,
      castId: CAST,
      leadName: 'Her',
      now: 2000,
      existing: { script: first.script, scenes: marked },
    })!;
    // As the Short's sync saves them (shortSceneCachePatch reads them through the normaliser).
    const after = normalizeSavedScenes(again.scenes);
    const mine = after.find(scene => scene.id === first.scenes[0]!.id)!;
    assert.deepEqual(mine.moodByHand, ['dayWeather']);
    assert.equal(mine.dayWeather, 'snow');
    assert.ok(after.filter(scene => scene !== mine).every(scene => scene.moodByHand === undefined));
  });

  it('a Short card’s edit written into its Shots (shortScenesWithBoard) marks nothing', () => {
    const made = dayAsShort({ day, castId: CAST, leadName: 'Her', now: 1000 })!;
    // The night Shot's Mix changed on the Shot page.
    const night = made.scenes.find(scene => scene.fromDaySlot === 'night')!;
    const opened = { scenes: made.scenes } as SceneToolCache;
    const page = set(
      { ...opened, ...openScenePatch(opened, night.id, 1500)! } as SceneToolCache,
      { intimateMix: 'solo' }
    );
    const first = { ...made, scenes: normalizeSavedScenes(scenesWithWorking(page, 1600)) };
    const edited = {
      ...day,
      slots: (day.slots ?? []).map(entry =>
        entry.id === 'morning' || entry.id === 'night'
          ? { ...entry, sceneHints: `${entry.sceneHints}, then stops` }
          : entry
      ),
    } as DayToolCache;
    const written = shortScenesWithBoard({
      day: edited,
      inStep: day,
      scenes: first.scenes,
      link: { castId: CAST, scriptId: first.script.id },
      now: 3000,
    });
    assert.equal(written?.length, 2, 'the cards’ edits went in');
    const saved2 = normalizeSavedScenes(written);
    assert.equal(saved2.find(scene => scene.fromDaySlot === 'morning')!.moodByHand, undefined);
    assert.deepEqual(saved2.find(scene => scene.fromDaySlot === 'night')!.moodByHand, [
      'intimateMix',
    ]);
  });
});

describe('the record read back (normalizeSavedScene)', () => {
  const raw = (moodByHand?: unknown) => ({
    id: 'shot-1',
    castId: CAST,
    name: 'Kitchen',
    slot,
    dayMood: 'everyday',
    takes: [],
    createdAt: 1,
    updatedAt: 1,
    ...(moodByHand === undefined ? {} : { moodByHand }),
  });

  it('an old Shot (no field): no record, and nothing else about it changes', () => {
    const scene = normalizeSavedScene(raw())!;
    assert.equal('moodByHand' in scene, false);
    // The same Shot with a record: only the record differs.
    const recorded = normalizeSavedScene(raw(['dayMood', 'intimatePlayful']))!;
    assert.deepEqual(recorded, { ...scene, moodByHand: ['dayMood', 'intimatePlayful'] });
  });

  it('malformed or empty: dropped', () => {
    for (const value of ['dayMood', 7, null, {}, { dayMood: true }, [], [3, null], ['']]) {
      assert.equal('moodByHand' in normalizeSavedScene(raw(value))!, false, JSON.stringify(value));
    }
    // A list with something known in it keeps what it knows.
    assert.deepEqual(normalizeSavedScene(raw([7, 'allowCompanions', null]))!.moodByHand, [
      'allowCompanions',
    ]);
  });

  it('unknown names dropped, duplicates once, in one order', () => {
    assert.deepEqual(
      normalizeSavedScene(raw(['dayWeather', 'outfit', 'dayMood', 'dayWeather', 'DAYMOOD']))!
        .moodByHand,
      ['dayMood', 'dayWeather']
    );
    assert.equal(normalizeSavedScene(raw(['slot', 'name']))!.moodByHand, undefined);
    assert.deepEqual(normalizeMoodByHand(['partnerCharacterId', 'partnerCharacterId']), [
      'partnerCharacterId',
    ]);
  });

  it('a save and a reload keep it', () => {
    const shot = saved(set(shotPage(), { intimateMix: 'solo' }));
    const [back] = normalizeSavedScenes(JSON.parse(JSON.stringify([shot])));
    assert.deepEqual(back!.moodByHand, ['intimateMix']);
    assert.deepEqual(back, shot);
  });
});

describe('copies of a Shot carry it', () => {
  it('the run bundle', () => {
    const shot = saved(set(shotPage(), { dayMood: 'suggestive' }));
    const bundled = runBundleSceneOf(shot);
    assert.deepEqual(bundled.moodByHand, ['dayMood', 'intimatePlayful']);
    assert.equal(runBundleSceneOf(shotPage().scenes![0]!).moodByHand, undefined);
    const back = normalizeRunBundle(
      JSON.parse(
        JSON.stringify({
          version: 1,
          runId: 'run-1',
          castId: CAST,
          settings: { model: 'm' },
          scenes: [bundled],
        })
      )
    )!;
    assert.deepEqual(back.scenes[0]!.moodByHand, ['dayMood', 'intimatePlayful']);
  });

  it('a Cast file: the fields it carries (not the partner: another Cast)', () => {
    const shot = {
      ...saved(set(shotPage(), { dayWeather: 'rain', partnerCharacterId: 'cast-b' })),
    };
    assert.deepEqual(shot.moodByHand, ['dayWeather', 'partnerCharacterId']);
    const file = castFileScenes([shot], CAST);
    assert.deepEqual(file[0]!.moodByHand, ['dayWeather']);
    const read = parseCastFileScenes(JSON.parse(JSON.stringify(file)));
    const [placed] = placeImportedScenes(read, 'cast-c', 50);
    assert.deepEqual(placed!.moodByHand, ['dayWeather']);
    // A Cast file from before: no record.
    const { moodByHand: _record, ...old } = file[0]!;
    assert.equal(placeImportedScenes(parseCastFileScenes([old]), 'cast-c', 50)[0]!.moodByHand, undefined);
  });
});
