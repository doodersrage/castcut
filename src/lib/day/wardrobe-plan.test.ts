import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { categoryLabel } from '@/lib/wardrobe/clothing-catalog-fields';
import { parseScript } from '../script/parse';
import type { DaySlot } from './planner';
import { planTakeOutfit } from './take-plan';
import {
  scriptStoryDays,
  wardrobePlanOf,
  type WardrobePlanShot,
  type WardrobePlanView,
} from './wardrobe-plan';

const outfits = categoryLabel('outfit');
const catalog = [
  { value: '', label: 'Default kit…' },
  { value: 'kit-romper', label: 'Black romper', group: outfits },
  { value: 'kit-jeans', label: 'Jeans and tee', group: outfits },
  { value: 'kit-wrap', label: 'Green wrap dress', group: outfits },
  { value: 'kit-sweater', label: 'Grey sweater dress', group: outfits },
];

const THREE_DAYS = `INT. KITCHEN - MORNING

Rae makes coffee.

EXT. PARK - AFTERNOON

She walks.

INT. BAR - NIGHT

She drinks.

INT. KITCHEN - MORNING

Rae makes coffee again.

INT. OFFICE - DAY

She works.

INT. BEDROOM - NIGHT

She sleeps.

INT. KITCHEN - NEXT DAY

The next morning, she leaves.
`;

const parsed = parseScript(THREE_DAYS);
const sceneId = (index: number) => parsed.scenes[index]!.id;
const shot = (
  id: string,
  scene: number,
  createdAt: number,
  slot: Partial<DaySlot> & { id?: string },
  extra: Partial<WardrobePlanShot> = {}
): WardrobePlanShot => ({
  id,
  name: id,
  createdAt,
  fromScript: { scriptId: 's1', sceneId: sceneId(scene) },
  slot: { id: parsed.scenes[scene]!.dayPart ?? 'afternoon', ...slot },
  ...extra,
});
const plan = (shots: WardrobePlanShot[], extra: Partial<Parameters<typeof wardrobePlanOf>[0]> = {}) =>
  wardrobePlanOf({
    scriptId: 's1',
    scenes: parsed.scenes,
    shots,
    mood: 'everyday',
    lead: { castId: 'cast-1' },
    catalog,
    hasPackshot: () => true,
    ...extra,
  });
const kitsOf = (view: WardrobePlanView, index: number) =>
  view.scenes[index]!.lead.map(entry => entry.kitId);

/** What a take builds for this Shot — planTakeOutfit, as the Shot page calls it. */
function takeKit(shots: WardrobePlanShot[], target: WardrobePlanShot): string | undefined {
  const slot = { label: '', ...target.slot } as DaySlot;
  return planTakeOutfit({
    target: slot,
    catalog,
    lookHasPlate: true,
    customGarment: false,
    dayMood: 'everyday',
    scene: {
      scenes: shots.some(entry => entry.id === target.id) ? shots : [...shots, target],
      activeSceneId: target.id,
    },
    workingSlots: [slot],
    latestSlots: [slot],
    salt: 'cast-1',
    hasPackshot: () => true,
  }).wardrobeId;
}

describe('wardrobe plan: story days from the headings', () => {
  it('starts a new day when the part of day goes backwards, or on NEXT DAY', () => {
    assert.deepEqual(scriptStoryDays(parsed.scenes), [1, 1, 1, 2, 2, 2, 3]);
  });

  it('reads DAYS LATER, A WEEK LATER, DAY 3 and an action line opening with THE NEXT MORNING', () => {
    const script = parseScript(`INT. A - MORNING

One.

INT. B - EVENING

Two.

INT. C - EVENING

The next morning, she wakes.

INT. D - DAYS LATER

Three.

INT. E - A WEEK LATER

Four.

INT. F - DAY 9

Five.

INT. G - EVENING

She says she will call tomorrow.
`);
    assert.deepEqual(scriptStoryDays(script.scenes), [1, 1, 2, 3, 4, 9, 9]);
  });

  it('keeps CONTINUOUS and LATER on the day before; an outline and a Short are one day', () => {
    const script = parseScript(`INT. A - NIGHT

One.

INT. B - CONTINUOUS

Two.

INT. C - LATER

Three.
`);
    assert.deepEqual(scriptStoryDays(script.scenes), [1, 1, 1]);
    assert.deepEqual(scriptStoryDays(parsed.scenes, { oneDay: true }), [1, 1, 1, 1, 1, 1, 1]);
    assert.deepEqual(scriptStoryDays(parsed.scenes, { outline: true }), [1, 1, 1, 1, 1, 1, 1]);
  });
});

describe('wardrobe plan: the lead’s outfit is today’s rule (scriptSceneOutfitKit, then the pick)', () => {
  it('a multi-day script whose Day 2 Shots wear another kit: each scene shows what its takes get', () => {
    const shots = [
      shot('d1-a', 0, 10, { wardrobeId: 'kit-jeans', wardrobeAuto: true }),
      shot('d1-b', 0, 11, { wardrobeId: 'kit-jeans', wardrobeAuto: true }),
      shot('d1-night', 2, 12, { wardrobeId: 'kit-romper', wardrobeAuto: true }),
      // Day 2's morning: two Shots in another kit.
      shot('d2-a', 3, 20, { wardrobeId: 'kit-wrap', wardrobeAuto: true }),
      shot('d2-b', 3, 21, { wardrobeId: 'kit-wrap', wardrobeAuto: true }),
    ];
    const view = plan(shots);
    assert.deepEqual(
      view.scenes.map(scene => scene.day),
      [1, 1, 1, 2, 2, 2, 3]
    );
    // Day 2's morning keeps its own (a Shot of the same scene comes first)…
    assert.deepEqual(kitsOf(view, 3), ['kit-wrap']);
    assert.equal(view.scenes[3]!.lead[0]!.tag, 'shots');
    // …but its office scene, with no Shot yet, takes the oldest of the day block anywhere in the
    // script (the rule is script-wide), and its night the evening's.
    assert.deepEqual(kitsOf(view, 4), ['kit-jeans']);
    assert.deepEqual(kitsOf(view, 5), ['kit-romper']);
    // Each matches what a take builds: an existing Shot's next take, and a new Shot's first.
    for (const existing of shots) {
      const index = parsed.scenes.findIndex(scene => scene.id === existing.fromScript!.sceneId);
      assert.ok(kitsOf(view, index).includes(takeKit(shots, existing)), existing.id);
    }
    for (const index of [1, 4, 5, 6]) {
      const fresh = shot(`new-${index}`, index, 99, {});
      assert.deepEqual(kitsOf(view, index), [takeKit(shots, fresh)], `scene ${index}`);
    }
  });

  it('a scene whose own Shots differ from the block’s first', () => {
    // Scene 2 (the park, afternoon) has its own Shots in the wrap dress; scene 1's is older.
    const two = [
      shot('first', 0, 10, { wardrobeId: 'kit-jeans', wardrobeAuto: true }),
      shot('park-a', 1, 20, { wardrobeId: 'kit-wrap', wardrobeAuto: true }),
      shot('park-b', 1, 21, { wardrobeId: 'kit-wrap', wardrobeAuto: true }),
    ];
    // Two Shots of the scene: each one's next take finds the other first — the wrap dress.
    assert.deepEqual(kitsOf(plan(two), 1), ['kit-wrap']);
    assert.equal(takeKit(two, two[1]!), 'kit-wrap');
    // One Shot of the scene alone: its next take finds no other of its scene, so it follows the
    // block's first (the jeans) — and the panel says so, as the take will do.
    const one = two.slice(0, 2);
    assert.deepEqual(kitsOf(plan(one), 1), ['kit-jeans']);
    assert.equal(takeKit(one, one[1]!), 'kit-jeans');
  });

  it('with no Shot at all, the first scene of each block picks and the rest follow it', () => {
    const view = plan([]);
    const morning = kitsOf(view, 0)[0];
    assert.ok(morning);
    assert.equal(view.scenes[0]!.lead[0]!.tag, 'first-take');
    assert.equal(morning, takeKit([], shot('n0', 0, 1, {})));
    // The afternoon follows the morning (one day block), the night has its own pick.
    assert.deepEqual(kitsOf(view, 1), [morning]);
    assert.deepEqual(kitsOf(view, 4), [morning]);
    assert.equal(kitsOf(view, 2)[0], takeKit([], shot('n2', 2, 1, {})));
    assert.deepEqual(kitsOf(view, 5), kitsOf(view, 2));
  });

  it('applies the lead-fit filter: a kit not in the lead’s catalog is not followed', () => {
    const shots = [shot('other-lead', 0, 10, { wardrobeId: 'kit-tuxedo', wardrobeAuto: true })];
    const view = plan(shots);
    assert.notEqual(kitsOf(view, 1)[0], 'kit-tuxedo');
    assert.equal(kitsOf(view, 1)[0], takeKit(shots, shot('n1', 1, 99, {})));
  });

  it('a locked kit, a Keep, a clothing photo or a mood with its own clothes: no arc', () => {
    assert.deepEqual(
      plan([], { lead: { castId: 'cast-1', lockedWardrobeId: 'kit-romper' } }).scenes.map(
        scene => scene.lead
      )[3],
      [{ kitId: 'kit-romper', tag: 'cast' }]
    );
    assert.deepEqual(plan([], { lead: { castId: 'cast-1', plateSource: 'keeper' } }).scenes[0]!.lead, [
      { tag: 'cast' },
    ]);
    assert.deepEqual(plan([], { lead: { castId: 'cast-1', customGarment: true } }).scenes[0]!.lead, [
      { tag: 'cast' },
    ]);
    assert.deepEqual(plan([], { mood: 'sport' }).scenes[0]!.lead, [{ tag: 'mood' }]);
  });

  it('Vacation has no blocks: a row per scene', () => {
    const view = plan([], { mood: 'vacation' });
    assert.equal(view.days[0]!.rows.length, 3);
    assert.ok(view.days[0]!.rows.every(row => row.block === null && row.scenes.length === 1));
  });

  it('groups each day into its day and evening rows', () => {
    const view = plan([]);
    assert.deepEqual(
      view.days.map(day => day.rows.map(row => [row.block, row.scenes])),
      [
        [
          ['day', [0, 1]],
          ['evening', [2]],
        ],
        [
          ['day', [3, 4]],
          ['evening', [5]],
        ],
        [['day', [6]]],
      ]
    );
  });

  it('lists the Shots dressed by hand and the typed story days that disagree; reads only its script’s', () => {
    const shots = [
      shot('hand', 1, 10, { wardrobeId: 'kit-wrap', outfitByHand: true }),
      shot('look', 2, 11, { lookId: 'look-2' }),
      shot('typed', 3, 12, { state: { storyDay: 1 } } as Partial<DaySlot>),
      shot('right', 0, 13, { state: { storyDay: 1 } } as Partial<DaySlot>),
      { ...shot('elsewhere', 0, 1, { outfitByHand: true }), fromScript: { scriptId: 's2', sceneId: 'x' } },
    ];
    const view = plan(shots);
    assert.deepEqual(
      view.ownOutfit.map(entry => [entry.shotId, entry.sceneIndex]),
      [
        ['hand', 1],
        ['look', 2],
      ]
    );
    assert.deepEqual(view.dayDisagrees, [{ shotId: 'typed', name: 'typed', typed: 1, planned: 2 }]);
  });
});
