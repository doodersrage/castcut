import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLIP_LINE_STALE_TEXT,
  clipLineHash,
  clipLineStale,
  keptStaleLine,
  keptStillStale,
  keptTakeStaleness,
  madeBeforeText,
  normalizeClipLineHash,
  normalizeTakeMadeFrom,
  sceneShotGroups,
  staleGroups,
  staleMarkText,
  takeShotGroups,
  takeStaleness,
} from './take-made-from';
import {
  createScene,
  normalizeSavedScenes,
  recordSceneFromWorking,
  sceneWorkingPatch,
  takeAsStill,
  type SavedScene,
  type SceneTake,
} from './scenes';
import { normalizeDaySlotStills, upsertDaySlotStill, type DaySlot } from './planner';
import { bestSceneTake, episodeKeptNote, episodeRedoWhy } from './episode-run';
import { keptClipNeeded } from './continuous-take';
import {
  keptTakeNeedsClip,
  nextRunStep,
  runFromScript,
  sceneKeptForRun,
  type SceneRun,
} from './scene-run';
import { createScript } from './scene-scripts';
import { draftShots } from './script-shots';
import { parseScript } from '../script/parse';

/** The adult check's list holds none of these takes. */
const CLEAR = () => 'clear' as const;

/**
 * Stale takes (3a) — the user's decision (2026-12-07): "Stale takes: record what each new take was
 * made from; mark 'Made before the line changed' (or beat, place and so on); rank such a take
 * below matching ones; a line change marks the clip, not the still. Old takes stay 'unknown' and
 * are never marked."
 */
const SLOT = {
  id: 'morning',
  label: 'Kitchen',
  location: 'kitchen',
  sceneHints: 'pours coffee at the counter',
  line: 'Coffee first.',
} as DaySlot;
const MOOD = { dayMood: 'everyday' };
const OUTFIT = { customGarmentDescription: 'a red coat', footwear: 'boots' };

const shot = (slot: Partial<DaySlot> = {}, mood: Record<string, unknown> = MOOD) =>
  createScene({
    castId: 'nora',
    id: 's1',
    name: 'Kitchen',
    slot: { ...SLOT, ...slot } as DaySlot,
    mood,
    outfit: OUTFIT,
    now: 1,
  });
/** A take made from `from` (its record and, with a clip, its words). */
const takeOf = (id: string, from: SavedScene | null, extra: Partial<SceneTake> = {}): SceneTake => ({
  id,
  promptId: id,
  imageUrl: `/${id}.png`,
  at: Number(id.replace(/\D/g, '')) || 1,
  ...(from ? { madeFrom: sceneShotGroups(from) } : {}),
  ...extra,
});
const withTakes = (scene: SavedScene, takes: SceneTake[], keptTakeId?: string): SavedScene => ({
  ...scene,
  takes,
  ...(keptTakeId ? { keptTakeId } : {}),
});

describe('what a take is made from (take-made-from.ts)', () => {
  it('hashes each group; the same shot reads the same, whatever order or blanks', () => {
    const a = sceneShotGroups(shot());
    const b = takeShotGroups({
      slot: { label: 'Kitchen', sceneHints: 'pours coffee at the counter', location: ' kitchen ', id: 'morning' } as DaySlot,
      mood: { dayMood: 'everyday', intimateMix: 'mixed', allowCompanions: false },
      outfit: { footwear: 'boots', customGarmentDescription: 'a red coat', plateImageUrl: '/p.png', customGarmentImageUrl: 'data:image/png;base64,AAAA' },
    });
    assert.deepEqual(a, b);
    assert.equal(a.v, 1);
    for (const group of ['beat', 'place', 'pose', 'people', 'kit', 'clothes', 'mood', 'weather', 'light', 'other'] as const) {
      assert.match(a[group] ?? '', /^[0-9a-z]+$/, group);
    }
    assert.equal(a.side, undefined, 'no side set: none recorded');
  });

  it('each group moves with its own fields only', () => {
    const was = sceneShotGroups(shot());
    const changed = (slot: Partial<DaySlot>, mood?: Record<string, unknown>) =>
      staleGroups({ madeFrom: was }, shot(slot, mood));
    assert.deepEqual(changed({ sceneHints: 'reads the paper' }), ['beat']);
    assert.deepEqual(changed({ location: 'garden' }), ['place']);
    assert.deepEqual(changed({ timeOfDay: 'evening' } as Partial<DaySlot>), ['place']);
    assert.deepEqual(changed({ poseLayout: 'sit' }), ['pose']);
    assert.deepEqual(changed({ poseCamera: { shot: 'head' } } as Partial<DaySlot>), ['pose']);
    assert.deepEqual(changed({ thirdCastId: 'cast-3' }), ['people']);
    assert.deepEqual(changed({}, { ...MOOD, partnerCharacterId: 'jason' }), ['people']);
    assert.deepEqual(changed({ wardrobeId: 'kit-1' }), ['kit']);
    assert.deepEqual(changed({}, { dayMood: 'sport' }), ['mood']);
    assert.deepEqual(changed({}, { ...MOOD, dayWeather: 'rain' }), ['weather']);
    assert.deepEqual(changed({ lighting: 'golden' } as Partial<DaySlot>), ['light']);
    assert.deepEqual(changed({ placeOnly: true }), ['other']);
  });

  it('what the still never reads leaves it matching: the line, the engine, Day’s old beat, an auto kit', () => {
    const was = sceneShotGroups(shot());
    for (const slot of [
      { line: 'Tea, then.' },
      { lineTone: 'whisper', replyLine: 'Sure.' },
      { engine: 'qwen' },
      { sceneHintsDay: 'a beat Day drew before' },
      { wardrobeId: 'auto-kit', wardrobeAuto: true },
      { narration: 'She never liked mornings.' },
    ] as Array<Partial<DaySlot>>) {
      assert.deepEqual(staleGroups({ madeFrom: was }, shot(slot)), [], JSON.stringify(slot));
    }
    // Intimate mix missing reads as Mixed (as the shot fingerprint).
    assert.deepEqual(staleGroups({ madeFrom: was }, shot({}, { ...MOOD, intimateMix: 'mixed' })), []);
  });

  it('the screen side marks a still only when a side it was made with is now the other side', () => {
    const none = sceneShotGroups(shot());
    const left = sceneShotGroups(shot({ poseLead: 'left' }));
    assert.deepEqual(staleGroups({ madeFrom: none }, shot({ poseLead: 'left' })), [], 'a side filled in');
    assert.deepEqual(staleGroups({ madeFrom: left }, shot()), [], 'a side cleared');
    assert.deepEqual(staleGroups({ madeFrom: left }, shot({ poseLead: 'right' })), ['side']);
  });

  it('the clothes are not compared on a Scene saved before it kept its outfit', () => {
    const was = sceneShotGroups(shot());
    const { outfit: _outfit, ...older } = shot();
    assert.deepEqual(staleGroups({ madeFrom: was }, older as SavedScene), []);
    assert.deepEqual(
      staleGroups({ madeFrom: was }, { ...shot(), outfit: { customGarmentDescription: 'a green dress' } }),
      ['clothes']
    );
  });
});

describe('unknown takes are never marked', () => {
  it('a take with no record (made before this release) is unknown: null, no mark', () => {
    const scene = shot({ sceneHints: 'a new beat' });
    const old = takeOf('t1', null);
    assert.equal(staleGroups(old, scene), null);
    assert.deepEqual(takeStaleness(old, scene), { still: [], clip: false });
    assert.equal(staleMarkText(staleGroups(old, scene)), '');
  });

  it('a record of another version, or a malformed one, is unknown', () => {
    const scene = shot({ sceneHints: 'a new beat' });
    const was = sceneShotGroups(shot());
    for (const madeFrom of [{ ...was, v: 2 }, { beat: was.beat }, 'abc', [was], { v: 1 }, { v: 1, beat: 'NOT A HASH!' }]) {
      assert.equal(staleGroups({ madeFrom: madeFrom as never }, scene), null, JSON.stringify(madeFrom));
    }
  });

  it('a clip with no recorded line, or no clip, is unknown', () => {
    const scene = shot({ line: 'Tea, then.' });
    assert.equal(clipLineStale({ clipUrl: '/c.mp4' }, scene), null);
    assert.equal(clipLineStale({ clipLine: clipLineHash(SLOT) }, scene), null);
    assert.equal(clipLineStale(null, scene), null);
  });

  it('Scenes as saved before (no records anywhere) read exactly as before', () => {
    const scene = withTakes(shot({ sceneHints: 'changed' }), [takeOf('t1', null), takeOf('t2', null, { clipUrl: '/c.mp4' })], 't1');
    assert.deepEqual(keptTakeStaleness(scene), { still: [], clip: false });
    assert.equal(keptStillStale(scene), false);
    assert.equal(sceneKeptForRun(scene), true);
    assert.equal(keptStaleLine(keptTakeStaleness(scene)), '');
    const pick = bestSceneTake(scene, () => undefined, CLEAR);
    assert.equal(pick?.take.id, 't2', 'the newest, as before');
    assert.equal(pick?.stale, undefined);
  });
});

describe('a line change marks the clip, not the still', () => {
  const made = shot();
  const take = takeOf('t1', made, { clipUrl: '/c.mp4', clipLine: clipLineHash(made.slot) });

  it('the line changed: the clip is stale, the still is not', () => {
    const now = shot({ line: 'Tea, then.' });
    assert.deepEqual(staleGroups(take, now), []);
    assert.equal(clipLineStale(take, now), true);
    assert.deepEqual(takeStaleness(take, now), { still: [], clip: true });
  });

  it('the words it says: tone, reply, dub language and the partner’s line count; spacing and quotes do not', () => {
    assert.equal(clipLineStale(take, shot({ line: '  “Coffee first.” ' })), false);
    assert.equal(clipLineStale(take, shot({ lineTone: 'natural' })), false);
    assert.equal(clipLineStale(take, shot({ lineTone: 'whisper' })), true);
    assert.equal(clipLineStale(take, shot({ replyLine: 'Sure.' })), true);
    assert.equal(clipLineStale(take, shot({ lineLanguage: 'French' })), true);
    assert.equal(clipLineStale(take, shot({ line: undefined, partnerLine: 'Morning.' })), true);
    // Her line said, his unspoken (as runDayAnimate): his doesn't count.
    assert.equal(clipLineStale(take, shot({ partnerLine: 'Morning.' })), false);
  });

  it('the beat changed: the still is stale, its clip still says the line', () => {
    const now = shot({ sceneHints: 'reads the paper' });
    assert.deepEqual(takeStaleness(take, now), { still: ['beat'], clip: false });
  });
});

describe('the marks', () => {
  it('names the group, two joined, three or more as the shot', () => {
    assert.equal(staleMarkText(['beat']), 'Made before the beat changed');
    assert.equal(staleMarkText(['place']), 'Made before the place changed');
    assert.equal(staleMarkText(['kit', 'clothes']), 'Made before the outfit changed');
    assert.equal(staleMarkText(['beat', 'place']), 'Made before the beat and the place changed');
    assert.equal(staleMarkText(['beat', 'place', 'pose']), 'Made before the shot changed');
    assert.equal(madeBeforeText(['people']), 'made before who is in it changed');
    assert.equal(staleMarkText([]), '');
    assert.equal(staleMarkText(null), '');
    assert.equal(CLIP_LINE_STALE_TEXT, 'Made before the line changed');
  });

  it('the kept take’s line: its still first, else its clip', () => {
    assert.equal(keptStaleLine({ still: ['beat'], clip: true }), 'Kept take made before the beat changed');
    assert.equal(keptStaleLine({ still: [], clip: true }), 'Kept take’s clip made before the line changed');
    assert.equal(keptStaleLine({ still: [], clip: false }), '');
  });
});

describe('recorded at queue time, carried to the Scene take', () => {
  it('a still’s record goes to its take (and the second of two takes); its clip’s words with its clip', () => {
    const scene = shot();
    const madeFrom = sceneShotGroups(scene);
    const clipLine = clipLineHash(scene.slot);
    const working = {
      ...sceneWorkingPatch(scene),
      stills: [
        {
          slotId: 'morning' as const,
          promptId: 'job-1',
          imageUrl: '/job-1.png',
          status: 'completed' as const,
          madeFrom,
          clipPromptId: 'clip-1',
          clipUrl: '/clip-1.mp4',
          clipStatus: 'completed' as const,
          clipLine,
          twoTakes: { promptId: 'job-2', imageUrl: '/job-2.png', status: 'completed' as const },
        },
      ],
    };
    const recorded = recordSceneFromWorking(scene, working, 50);
    const [first, second] = recorded.takes;
    assert.deepEqual(first?.madeFrom, madeFrom);
    assert.equal(first?.clipLine, clipLine);
    assert.deepEqual(second?.madeFrom, madeFrom);
    assert.equal(second?.clipLine, undefined);
    // Back on the card and filed again: both stay.
    const still = takeAsStill('morning', first!);
    assert.deepEqual(still.madeFrom, madeFrom);
    assert.equal(still.clipLine, clipLine);
  });

  it('a new take, or a new clip queued, that says nothing of them drops the old ones', () => {
    const madeFrom = sceneShotGroups(shot());
    const start = normalizeDaySlotStills([
      { slotId: 'morning', promptId: 'job-1', status: 'completed', madeFrom, clipPromptId: 'c1', clipStatus: 'completed', clipUrl: '/c1.mp4', clipLine: 'abc' },
    ]);
    const newTake = upsertDaySlotStill(start, { slotId: 'morning', promptId: 'job-2', status: 'queued' })[0]!;
    assert.equal(newTake.madeFrom, undefined);
    assert.equal(newTake.clipLine, undefined);
    assert.ok(!('madeFrom' in newTake), 'left out, not set to undefined');
    const newClip = upsertDaySlotStill(start, { slotId: 'morning', clipPromptId: 'c2', clipStatus: 'queued', clipUrl: undefined })[0]!;
    assert.deepEqual(newClip.madeFrom, madeFrom, 'the take is the same');
    assert.equal(newClip.clipLine, undefined);
    const said = upsertDaySlotStill(start, { slotId: 'morning', clipPromptId: 'c2', clipStatus: 'queued', clipLine: 'def' })[0]!;
    assert.equal(said.clipLine, 'def');
    // Make it longer / Add voice: the same words, a new copy of the clip.
    const longer = upsertDaySlotStill(start, { slotId: 'morning', clipUrl: '/c1-long.mp4', clipPromptId: 'c1-long' })[0]!;
    assert.equal(longer.clipLine, 'abc');
  });

  it('a take filed again with another clip that says nothing of its words: unknown', () => {
    const scene = withTakes(shot(), [takeOf('job-1', shot(), { clipUrl: '/c1.mp4', clipLine: 'abc' })]);
    const working = {
      ...sceneWorkingPatch(scene),
      stills: [{ slotId: 'morning' as const, promptId: 'job-1', imageUrl: '/job-1.png', status: 'completed' as const, clipUrl: '/c2.mp4', clipStatus: 'completed' as const }],
    };
    const recorded = recordSceneFromWorking(scene, working, 50);
    assert.equal(recorded.takes[0]?.clipUrl, '/c2.mp4');
    assert.equal(recorded.takes[0]?.clipLine, undefined);
    assert.ok(recorded.takes[0]?.madeFrom, 'the take’s own record stays');
  });
});

describe('stored data read back', () => {
  it('normalisers keep good records and drop malformed ones', () => {
    const madeFrom = sceneShotGroups(shot());
    assert.deepEqual(normalizeTakeMadeFrom(madeFrom), madeFrom);
    assert.deepEqual(normalizeTakeMadeFrom({ v: 1, beat: 'abc', junk: 'x', place: 7 }), { v: 1, beat: 'abc' });
    assert.equal(normalizeTakeMadeFrom(null), undefined);
    assert.equal(normalizeClipLineHash('abc123'), 'abc123');
    assert.equal(normalizeClipLineHash(''), undefined);
    assert.equal(normalizeClipLineHash(42), undefined);
    assert.equal(normalizeClipLineHash('<script>'), undefined);
  });

  it('a Scene saved before (no records) loads unchanged; a saved record and a clip’s words load; malformed ones go', () => {
    const madeFrom = sceneShotGroups(shot());
    const [loaded] = normalizeSavedScenes([
      {
        ...shot(),
        takes: [
          { id: 'old', imageUrl: '/old.png', at: 5 },
          { id: 'new', imageUrl: '/new.png', at: 6, madeFrom, clipUrl: '/c.mp4', clipLine: 'abc' },
          { id: 'bad', imageUrl: '/bad.png', at: 7, madeFrom: { v: 9 }, clipLine: 'abc' },
        ],
      },
    ]);
    const [old, made, bad] = loaded!.takes;
    assert.deepEqual(Object.keys(old!).sort(), ['at', 'id', 'imageUrl']);
    assert.deepEqual(made?.madeFrom, madeFrom);
    assert.equal(made?.clipLine, 'abc');
    assert.equal(bad?.madeFrom, undefined);
    assert.equal(bad?.clipLine, undefined, 'no clip: no words');
  });

  it('a still read back keeps its record, drops a malformed one', () => {
    const madeFrom = sceneShotGroups(shot());
    const [still] = normalizeDaySlotStills([
      { slotId: 'morning', promptId: 'job-1', madeFrom, clipLine: 'abc' },
    ]);
    assert.deepEqual(still?.madeFrom, madeFrom);
    assert.equal(still?.clipLine, 'abc');
    const [bad] = normalizeDaySlotStills([
      { slotId: 'morning', promptId: 'job-1', madeFrom: 'x' as never, clipLine: 5 as never },
    ]);
    assert.ok(!('madeFrom' in bad!) && !('clipLine' in bad!));
  });
});

describe('ranking: a take made before the shot changed ranks below matching and unknown ones', () => {
  const was = shot();
  const now = shot({ sceneHints: 'reads the paper' });

  it('a matching take beats a newer stale one, an unknown one beats it too', () => {
    const scene = withTakes(now, [takeOf('t1', now), takeOf('t2', was)]);
    assert.equal(bestSceneTake(scene, () => undefined, CLEAR)?.take.id, 't1');
    const unknown = withTakes(now, [takeOf('t1', null), takeOf('t2', was)]);
    assert.equal(bestSceneTake(unknown, () => undefined, CLEAR)?.take.id, 't1');
  });

  it('even past its checks: a stale take that passed ranks below a matching one with a miss', () => {
    const scene = withTakes(now, [takeOf('t1', now), takeOf('t2', was)]);
    const checks = { t1: { face: 0.2, faceMiss: 'face differs' }, t2: { face: 0.9 } } as Record<string, unknown>;
    const pick = bestSceneTake(scene, id => checks[id] as never, CLEAR);
    assert.equal(pick?.take.id, 't1');
    assert.equal(pick?.stale, undefined);
  });

  it('only stale takes: the best of them, said stale', () => {
    const scene = withTakes(now, [takeOf('t1', was), takeOf('t2', was)]);
    const pick = bestSceneTake(scene, () => undefined, CLEAR);
    assert.equal(pick?.take.id, 't2');
    assert.deepEqual(pick?.stale, ['beat']);
  });

  it('no shot given (older callers): nothing is stale', () => {
    const pick = bestSceneTake({ takes: [takeOf('t1', was), takeOf('t2', null)] }, () => undefined, CLEAR);
    assert.equal(pick?.take.id, 't2');
    assert.equal(pick?.stale, undefined);
  });

  it('only stale takes: rendered again while the redos allow, at least once', () => {
    const scene = withTakes(now, [takeOf('t1', was)]);
    const pick = bestSceneTake(scene, () => undefined, CLEAR);
    assert.equal(episodeRedoWhy(pick, 0, 1), 'made before the beat changed', 'once, even with no redos asked');
    assert.equal(episodeRedoWhy(pick, 0, 2), null);
    assert.equal(episodeRedoWhy(pick, 2, 2), 'made before the beat changed');
    assert.equal(episodeRedoWhy(pick, 2, 3), null);
    // A matching take that passed: kept.
    assert.equal(episodeRedoWhy(bestSceneTake(withTakes(now, [takeOf('t1', now)]), () => undefined, CLEAR), 0, 1), null);
    // No take at all, as before.
    assert.equal(episodeRedoWhy(null, 1, 1), 'no take to keep');
    assert.equal(episodeRedoWhy(null, 0, 1), null);
  });

  it('kept anyway (the budget spent): flagged "Kept by the run — made before the beat changed"', () => {
    const pick = bestSceneTake(withTakes(now, [takeOf('t1', was)]), () => undefined, CLEAR)!;
    assert.deepEqual(episodeKeptNote(pick, []), {
      why: 'made before the beat changed',
      note: 'Kept by the run — made before the beat changed',
    });
    assert.deepEqual(episodeKeptNote(pick, ['face not checked']), {
      why: 'face not checked, made before the beat changed',
      note: 'Kept by the run — check it: face not checked, made before the beat changed',
    });
    const clean = bestSceneTake(withTakes(now, [takeOf('t1', now)]), () => undefined, CLEAR)!;
    assert.equal(episodeKeptNote(clean, []), null);
  });
});

describe('a run skips a kept Scene only when its kept take matches (skipKept)', () => {
  const SOURCE = 'INT. KITCHEN - DAY\n\nShe pours coffee.\n';
  const parsed = parseScript(SOURCE);
  const was = { ...shot(), id: 'a' };
  const now = { ...shot({ sceneHints: 'reads the paper' }), id: 'a' };
  const script = {
    ...createScript({ castId: 'nora', source: SOURCE, id: 'sc1', name: 'Draft', now: 1 })!,
    shots: draftShots(parsed.scenes[0]!).map(entry => ({ ...entry, madeSceneId: 'a' })),
  };

  it('a kept stale take is not treated as kept: the run takes the Scene in and renders it', () => {
    const stale = withTakes(now, [takeOf('t1', was)], 't1');
    assert.equal(sceneKeptForRun(stale), false);
    const run = { ...runFromScript({ script, scenes: [stale], now: 1 }), state: 'running' as const, startedAt: 1 };
    assert.equal(run.items[0]?.include, true);
    assert.deepEqual(nextRunStep(run, [stale], 2), { kind: 'scene', sceneId: 'a' });
  });

  it('a kept matching or unknown take is kept, as before', () => {
    for (const kept of [withTakes(now, [takeOf('t1', now)], 't1'), withTakes(now, [takeOf('t1', null)], 't1')]) {
      assert.equal(sceneKeptForRun(kept), true);
      const run = { ...runFromScript({ script, scenes: [kept], now: 1 }), state: 'running' as const, startedAt: 1 };
      assert.equal(run.items[0]?.include, false);
      assert.deepEqual(nextRunStep({ ...run, items: [{ sceneId: 'a', include: true }] }, [kept], 2), {
        kind: 'done',
        reason: 'finished',
      });
    }
  });

  it('a stale clip alone keeps the take kept: it needs a new clip, not a new take (a run kept it)', () => {
    const made = shot();
    const lineNow = { ...shot({ line: 'Tea, then.' }), id: 'a' };
    const kept: SavedScene = {
      ...withTakes(lineNow, [takeOf('t1', made, { clipUrl: '/c.mp4', clipLine: clipLineHash(made.slot) })], 't1'),
      keptBy: { takeId: 't1', by: 'run' },
    };
    assert.equal(sceneKeptForRun(kept), true);
    assert.equal(keptClipNeeded(kept, [kept]), true);
    const run = {
      ...runFromScript({ script, scenes: [kept], now: 1 }),
      items: [{ sceneId: 'a', include: true }],
      state: 'running' as const,
      startedAt: 1,
      auto: { keep: true, redo: 1, animate: true },
    } as SceneRun;
    assert.equal(keptTakeNeedsClip(run, kept, [kept]), true);
    assert.deepEqual(nextRunStep(run, [kept], 2), { kind: 'animate', sceneId: 'a' });
    // Its clip says the line as it is: no clip needed.
    const same = withTakes({ ...made, id: 'a' }, kept.takes, 't1');
    assert.equal(keptClipNeeded(same, [same]), false);
    assert.equal(keptTakeNeedsClip(run, same, [same]), false);
    // A clip made before its words were recorded: unknown, not needed (as before).
    const unknown = withTakes(lineNow, [takeOf('t1', made, { clipUrl: '/c.mp4' })], 't1');
    assert.equal(keptClipNeeded(unknown, [unknown]), false);
  });
});
