/**
 * Mood plan step 3b: a Short's Shots follow its Mood, Mix, Weather and Partner when you change
 * them on the Short page; set-by-hand fields stay; Shots with their own value and no record are
 * asked about once; the script's partner stays; kept takes stay kept and are marked.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseScript } from '../script/parse';
import type { SavedScene } from './scenes';
import { normalizeSavedScenes } from './scenes';
import { shortScenesWithBoard } from './day-as-short';
import {
  SHORT_FOLLOW_USE_LABEL,
  shortFollowKeepLabel,
  shortFollowQuestion,
  shortFollowChangedFields,
  shortFollowLine,
  shortFollowPlan,
  shortFollowScenes,
} from './short-mood-follow';
import { keptStaleStays, sceneShotGroups, staleMarkText, staleParts } from './take-made-from';

const link = { castId: 'cast-a', scriptId: 'script-short' };
const slot = { id: 'evening', label: 'Evening', location: 'kitchen', sceneHints: 'cooking' };

function shot(id: string, extra: Partial<SavedScene> = {}): SavedScene {
  return {
    id,
    castId: 'cast-a',
    name: id,
    slot: slot as SavedScene['slot'],
    takes: [],
    createdAt: 1,
    updatedAt: 2,
    fromScript: { scriptId: 'script-short', sceneId: 'scene-1', shotId: `${id}-shot` },
    ...extra,
  } as SavedScene;
}

const intimateMixed = { dayMood: 'intimate', intimateMix: 'mixed' };
const everydaySolo = { dayMood: 'everyday', intimateMix: 'solo' };

describe('a Short’s Shots follow its mood (3b)', () => {
  it('moves only on the fields the Short changed: a pose or beat edit moves no Shot', () => {
    assert.deepEqual(shortFollowChangedFields(intimateMixed, intimateMixed), []);
    const plan = shortFollowPlan({
      scenes: [shot('a', { dayMood: 'intimate', intimateMix: 'mixed' })],
      link,
      before: { ...intimateMixed, slots: [slot] } as never,
      after: { ...intimateMixed, slots: [{ ...slot, sceneHints: 'dancing' }] } as never,
    });
    assert.deepEqual(plan.fields, []);
    assert.deepEqual(plan.follow, {});
  });

  it('Mood carries Playful: Intimate → Intimate · Playful is a Mood change', () => {
    assert.deepEqual(
      shortFollowChangedFields({ dayMood: 'intimate' }, { dayMood: 'intimate', intimatePlayful: true }),
      ['dayMood']
    );
    assert.deepEqual(shortFollowChangedFields({ dayMood: 'intimate' }, { dayMood: 'raunchy' }), [
      'dayMood',
    ]);
  });

  it('copies follow, hand-set fields stay, others are asked about, other Shots are untouched', () => {
    const scenes = [
      shot('copy', { dayMood: 'intimate', intimateMix: 'mixed' }),
      shot('hand', {
        dayMood: 'suggestive',
        intimateMix: 'duo',
        moodByHand: ['dayMood', 'intimatePlayful', 'intimateMix'],
      }),
      shot('own', { dayMood: 'suggestive', intimateMix: 'duo' }),
      shot('other-script', {
        dayMood: 'intimate',
        fromScript: { scriptId: 'another', sceneId: 's', shotId: 'x' },
      }),
      shot('other-cast', { castId: 'cast-b', dayMood: 'intimate' }),
    ];
    const plan = shortFollowPlan({ scenes, link, before: intimateMixed, after: everydaySolo });
    assert.deepEqual(plan.fields, ['dayMood', 'intimateMix']);
    assert.deepEqual(plan.follow, { copy: ['dayMood', 'intimateMix'] });
    assert.deepEqual(plan.handSet, ['hand']);
    assert.deepEqual(plan.ask, { own: ['dayMood', 'intimateMix'] });

    // Not answered yet: only the copy follows.
    const now = shortFollowScenes({ scenes, plan, after: everydaySolo, now: 10 });
    assert.deepEqual(
      now.map(scene => [scene.id, scene.dayMood, scene.intimateMix]),
      [['copy', 'everyday', 'solo']]
    );
    // "Follow the Short": the asked Shot takes it too.
    const followed = shortFollowScenes({ scenes, plan, after: everydaySolo, answer: 'follow' });
    assert.ok(!followed.some(scene => scene.id === 'hand'), 'a set-by-hand Shot never changes');
    assert.deepEqual(
      followed.map(scene => [scene.id, scene.dayMood, scene.intimateMix]),
      [
        ['copy', 'everyday', 'solo'],
        ['own', 'everyday', 'solo'],
      ]
    );
    // "Keep their own": recorded as set by hand, so it is never asked again.
    const kept = shortFollowScenes({ scenes, plan, after: everydaySolo, answer: 'keep' });
    const own = kept.find(scene => scene.id === 'own')!;
    assert.equal(own.dayMood, 'suggestive');
    assert.deepEqual(own.moodByHand, ['dayMood', 'intimatePlayful', 'intimateMix']);
    const again = shortFollowPlan({
      scenes: scenes.map(scene => kept.find(entry => entry.id === scene.id) ?? scene),
      link,
      before: everydaySolo,
      after: intimateMixed,
    });
    assert.deepEqual(again.ask, {});
    assert.ok(again.handSet.includes('own'));
  });

  it('the script’s partner stays (Q3 B); a Shot whose scene names none follows the Short’s', () => {
    const script = {
      source: 'INT. KITCHEN - NIGHT\n\nALEX\nHi.\n\nSAM\nHello.\n\nINT. HALL - NIGHT\n\nALEX\nAlone.\n',
      castMap: { ALEX: 'cast-a', SAM: 'cast-partner' },
    };
    const [kitchen, hall] = parseScript(script.source).scenes;
    const scenes = [
      shot('named', {
        partnerCharacterId: 'cast-old',
        fromScript: { scriptId: 'script-short', sceneId: kitchen!.id, shotId: 'k' },
      }),
      shot('unnamed', {
        partnerCharacterId: 'cast-old',
        fromScript: { scriptId: 'script-short', sceneId: hall!.id, shotId: 'h' },
      }),
    ];
    const plan = shortFollowPlan({
      scenes,
      link,
      before: { partnerCharacterId: 'cast-old' },
      after: { partnerCharacterId: 'cast-new' },
      script,
    });
    assert.deepEqual(plan.follow, { unnamed: ['partnerCharacterId'] });
    assert.deepEqual(plan.scriptPeople, ['named']);
  });

  it('a kept take — by hand or by a run — stays kept and gets the mark', () => {
    for (const by of ['hand', 'run'] as const) {
      const before = shot('copy', { dayMood: 'intimate' });
      const take = { id: 't1', promptId: 't1', imageUrl: '/t1.png', at: 1, madeFrom: sceneShotGroups(before) };
      const scenes = [{ ...before, takes: [take], keptTakeId: 't1', keptBy: { takeId: 't1', by } }];
      const plan = shortFollowPlan({
        scenes: scenes as SavedScene[],
        link,
        before: { dayMood: 'intimate' },
        after: { dayMood: 'everyday' },
      });
      const [after] = shortFollowScenes({
        scenes: scenes as SavedScene[],
        plan,
        after: { dayMood: 'everyday' },
      });
      assert.equal(after!.keptTakeId, 't1', by);
      assert.deepEqual(staleParts(take, after!), ['mood'], by);
      assert.equal(staleMarkText(staleParts(take, after!)), 'Made before the mood changed');
      assert.ok(keptStaleStays(after!), `${by}: a run keeps it, the new take goes beside it`);
    }
  });

  it('a run-kept take stale in anything but mood, people or weather goes as before', () => {
    const before = shot('s', { dayMood: 'everyday' });
    const take = { id: 't1', promptId: 't1', imageUrl: '/t1.png', at: 1, madeFrom: sceneShotGroups(before) };
    const now = { ...before, slot: { ...before.slot, sceneHints: 'dancing' } };
    const scene = { ...now, takes: [take], keptTakeId: 't1', keptBy: { takeId: 't1', by: 'run' as const } };
    assert.equal(keptStaleStays(scene as SavedScene), null);
  });

  it('says what it did in three groups', () => {
    assert.equal(
      shortFollowLine({ followed: 9, handSet: 2, noRecord: 1 }),
      'The Short’s change: 9 Shots follow it, 2 Shots keep their own (set by hand), 1 Shot keeps its own (not known who set it).'
    );
    assert.equal(shortFollowLine({ followed: 0, handSet: 0, noRecord: 0 }), null);
  });

  it('asks in the menu’s words', () => {
    assert.equal(
      shortFollowQuestion(3, ['dayMood']),
      '3 Shots have their own mood. Keep theirs, or change them to the Short’s?'
    );
    assert.equal(
      shortFollowQuestion(2, ['intimateMix']),
      '2 Shots have their own mix. Keep theirs, or change them to the Short’s?'
    );
    assert.equal(
      shortFollowQuestion(1, ['dayWeather']),
      '1 Shot has its own weather. Keep its own, or change it to the Short’s?'
    );
    assert.equal(
      shortFollowQuestion(2, ['dayMood', 'partnerCharacterId']),
      '2 Shots have their own mood and partner. Keep theirs, or change them to the Short’s?'
    );
  });

  it('the buttons: "Keep its own" for one Shot, "Keep theirs" for more; "Use the Short’s"', () => {
    assert.equal(shortFollowKeepLabel(1), 'Keep its own');
    assert.equal(shortFollowKeepLabel(2), 'Keep theirs');
    assert.equal(SHORT_FOLLOW_USE_LABEL, 'Use the Short’s');
    assert.equal(
      shortFollowLine({ followed: 1, handSet: 1, noRecord: 2, scriptPeople: 1 }),
      'The Short’s change: 1 Shot follows it, 1 Shot keeps its own (set by hand), 2 Shots keep their own (not known who set it), 1 Shot keeps the script’s partner.'
    );
  });

  it('the mark names the field: the mix or the partner, never the mood for another field', () => {
    const was = shot('s', { dayMood: 'intimate', intimateMix: 'mixed', partnerCharacterId: 'p-old' });
    const take = { id: 't', promptId: 't', imageUrl: '/t.png', at: 1, madeFrom: sceneShotGroups(was) };
    const mark = (now: Partial<SavedScene>, scenes?: SavedScene[]) =>
      staleMarkText(staleParts(take, { ...was, ...now } as SavedScene, undefined, scenes));
    assert.equal(mark({ dayMood: 'everyday' }), 'Made before the mood changed');
    assert.equal(mark({ intimatePlayful: true }), 'Made before the mood changed');
    assert.equal(mark({ intimateMix: 'solo' }), 'Made before the mix changed');
    assert.equal(mark({ dayMood: 'everyday', intimateMix: 'solo' }), 'Made before the mood and the mix changed');
    assert.equal(mark({ dayWeather: 'rain' }), 'Made before the weather changed');
    assert.equal(
      mark({ partnerCharacterId: 'p-new' }, [was]),
      'Made before the partner changed'
    );
    // Not known to be the partner alone (another Cast came in too): who is in it.
    assert.equal(
      mark({ partnerCharacterId: 'p-new', allowCompanions: true }, [was]),
      'Made before who is in it changed'
    );
    // Each field named only if it really changed: Playful is the mood, not the mix.
    assert.doesNotMatch(mark({ intimatePlayful: true }), /mix/);
    assert.doesNotMatch(mark({ intimateMix: 'duo' }), /mood/);
  });

  it('an upgrade or a sync changes no Shot and shows no mark', () => {
    const before = shot('copy', { dayMood: 'intimate', intimateMix: 'mixed' });
    const take = { id: 't', promptId: 't', imageUrl: '/t.png', at: 1, madeFrom: sceneShotGroups(before) };
    const scenes = [{ ...before, takes: [take], keptTakeId: 't', fromDaySlot: 'evening' }] as SavedScene[];
    // Upgrade: the stored Shots read back as they were.
    const read = normalizeSavedScenes(JSON.parse(JSON.stringify(scenes)));
    assert.equal(read[0]?.dayMood, 'intimate');
    assert.deepEqual(staleParts(take, read[0]!), []);
    // A sync of the board after its mood changed (no moment changed): no Shot is written.
    const day = { slots: [slot], dayLength: 1, dayMood: 'intimate' } as never;
    const changed = shortScenesWithBoard({
      day: { ...(day as object), dayMood: 'everyday' } as never,
      inStep: day,
      scenes,
      link,
    });
    assert.ok(!changed?.some(scene => scene.dayMood !== 'intimate'), 'no Shot’s mood moves');
    assert.deepEqual(staleParts(take, (changed?.[0] ?? scenes[0])!), []);
  });
});
