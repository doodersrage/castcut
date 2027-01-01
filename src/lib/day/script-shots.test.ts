import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseScript } from '../script/parse';
import { resolveDayPoseHeadcount } from './planner';
import { createScene, normalizeSavedScene, sceneCutShots, scriptScenesInOrder } from './scenes';
import { createScript, normalizeSavedScript, setScriptShotsPatch } from './scene-scripts';
import {
  newShotIds,
  addedShot,
  isOffscreenCue,
  sceneShowsOthers,
  offscreenOnlySpeakers,
  draftShots,
  shotShowsNobody,
  withOffscreenLines,
  lineSeconds,
  sceneLocationOf,
  shotLabel,
  shotSceneDraft,
  shotsForScene,
  mergedShot,
  movedShot,
  normalizePlannedShots,
  scriptShotCompanions,
  splitShot,
  withoutOthersSentences,
  withoutOtherPlaces,
  withSceneShots,
  shotIdsInUse,
  cueAsName,
  introLabel,
  type PlannedShot,
} from './script-shots';
import { scriptShotOther } from './partner-stand-in';
import { animaticShotKey } from '../film/animatic';
import { applyCutShotEdits, type CutShotEdits, type KeyedShot } from '../film/cut-plan';
import { cutReservedShotKeys } from '../film/cut-scripts';
import { removePlannedShotAt, restorePlannedShotAt } from './script-loss';

const SOURCE = [
  'INT. KITCHEN - MORNING',
  '',
  'Nora pours coffee. Mateo leans in the doorway.',
  '',
  'NORA',
  'Coffee first.',
  '',
  'MATEO',
  'You always say that.',
  '',
  'NORA',
  'And I always mean it.',
  '',
  'EXT. ROOFTOP - NIGHT',
  '',
  'The city hums.',
  '',
  'Wind takes her scarf.',
  '',
].join('\n');

const parsed = parseScript(SOURCE);
const kitchen = parsed.scenes[0]!;
const rooftop = parsed.scenes[1]!;
const cast = [
  { id: 'nora', name: 'Nora Ortiz' },
  { id: 'mateo', name: 'Matéo Ruiz' },
];

describe('shot lists from a script (M3 S4)', () => {
  it('drafts an establishing wide, the dialogue line by line, and a reaction as an exchange ends', () => {
    const shots = draftShots(kitchen);
    assert.deepEqual(
      shots.map(shot => [shot.id, shot.purpose, shot.framing, shot.who.join('+'), shot.line ?? '']),
      [
        ['int-kitchen-morning~1', 'establishing', 'full', 'NORA+MATEO', ''],
        ['int-kitchen-morning~2', 'dialogue', 'waist', 'NORA', 'Coffee first.'],
        ['int-kitchen-morning~3', 'dialogue', 'waist', 'MATEO', 'You always say that.'],
        ['int-kitchen-morning~4', 'dialogue', 'head', 'NORA', 'And I always mean it.'],
        ['int-kitchen-morning~5', 'reaction', 'head', 'MATEO', ''],
      ]
    );
    assert.equal(shots[0]!.action, 'Nora pours coffee. Mateo leans in the doorway.');
    assert.equal(lineSeconds('Coffee first.'), 2);
  });

  it('covers a scene with no dialogue in action shots', () => {
    assert.deepEqual(
      draftShots(rooftop).map(shot => [shot.purpose, shot.action]),
      [
        ['establishing', 'The city hums.'],
        ['action', 'Wind takes her scarf.'],
      ]
    );
  });

  it("replaces one scene's list in place and adds a shot with a free id", () => {
    const all = [...draftShots(kitchen), ...draftShots(rooftop)];
    const fewer = withSceneShots(all, kitchen.id, draftShots(kitchen).slice(0, 2), shotIdsInUse({ id: '' }, [], ''));
    assert.deepEqual(
      fewer.map(shot => shot.id),
      ['int-kitchen-morning~1', 'int-kitchen-morning~2', 'ext-rooftop-night~1', 'ext-rooftop-night~2']
    );
    assert.equal(addedShot(fewer, kitchen).id, 'int-kitchen-morning~3');
    assert.equal(shotsForScene(fewer, rooftop.id).length, 2);
    assert.equal(shotLabel('1', 0), '1A');
    assert.equal(shotLabel('12', 27), '12AB');
  });

  it('a scene’s new shots take no id of another scene’s shot or of a Shot; those it has keep theirs', () => {
    const ids = (shots: readonly PlannedShot[], scene: string) =>
      shotsForScene(shots, scene).map(shot => shot.id);
    const draft = draftShots(kitchen);
    // The rooftop had the kitchen's name when its shots were numbered.
    const renamed = draft.slice(0, 2).map(shot => ({ ...shot, sceneId: rooftop.id }));
    const made = [{ fromScript: { scriptId: 'one', sceneId: rooftop.id, shotId: `${kitchen.id}~4` } }];
    const inUse = shotIdsInUse(
      { id: 'one', shots: renamed },
      [...made, { fromScript: { scriptId: 'another', sceneId: 'other', shotId: `${kitchen.id}~3` } }, {}],
      kitchen.id
    );
    const all = normalizePlannedShots(withSceneShots(renamed, kitchen.id, draft, inUse))!;
    assert.deepEqual(ids(all, rooftop.id), renamed.map(shot => shot.id));
    assert.equal(ids(all, kitchen.id).length, draft.length);
    assert.ok(ids(all, kitchen.id).includes(`${kitchen.id}~3`));
    assert.ok(!ids(all, kitchen.id).includes(`${kitchen.id}~4`));
    // One a Shot was made from comes back under its id (Undo of a removed shot).
    const back = { ...draft[3]!, id: `${kitchen.id}~4`, madeSceneId: 'made' };
    assert.deepEqual(ids(withSceneShots(renamed, kitchen.id, [back], inUse), kitchen.id), [back.id]);
    // Drafted again: the ids it has stay, so its Shots do too.
    const again = withSceneShots(all, kitchen.id, shotsForScene(all, kitchen.id), inUse);
    assert.deepEqual(ids(again, kitchen.id), ids(all, kitchen.id));
  });

  it('an id asked for that another shot has is never given, also when the count comes to it', () => {
    const inUse = shotIdsInUse({ id: 'one', shots: [{ id: 'hall~1', sceneId: 'attic' }] }, [], 'hall');
    const newId = newShotIds('hall', inUse);
    assert.deepEqual([newId('hall~1'), newId('hall~1'), newId('hall~9')], ['hall~2', 'hall~3', 'hall~9']);
  });

  describe('a scene drafted again once its planned shots were all removed', () => {
    const HALL = 'INT. HALL - DAY\n\nNora waves.\n\nNORA\nMorning.\n';
    const ATTIC = 'INT. ATTIC - NIGHT\n\nRain.\n';
    const [hall] = parseScript(HALL).scenes;
    /** A Shot with a kept take, made from this shot. */
    const kept = (id: string, sceneId: string, shotId: string, now: number) => ({
      ...createScene({ castId: 'nora', name: id, id, takes: [{ id: `t-${id}`, imageUrl: `/${id}.png`, at: now }], fromScript: { scriptId: 'one', sceneId, shotId }, now }),
      keptTakeId: `t-${id}`,
    });
    const played = (source: string, shots: readonly PlannedShot[] | undefined, made: ReturnType<typeof kept>[]) =>
      sceneCutShots(scriptScenesInOrder(made, { id: 'one', source, shots }), 'nora', 3, true).map(shot => shot.key);

    for (const [what, source, without] of [
      ['one scene', HALL, ['m0', 'm1']],
      ['two scenes', `${HALL}\n${ATTIC}`, ['m2']],
    ] as const)
      it(`${what}: its Shots play again, as before`, () => {
        const shots = parseScript(source).scenes.flatMap(draftShots);
        const made = shots.map((shot, at) => kept(`m${at}`, shot.sceneId, shot.id, at + 1));
        const all = made.map(one => one.id);
        const linked = shots.map((shot, at) => ({ ...shot, madeSceneId: `m${at}` }));
        assert.deepEqual(played(source, linked, made), all);
        const left = linked.filter(shot => shot.sceneId !== hall!.id);
        assert.deepEqual(played(source, left, made), without, 'removed');
        const inUse = shotIdsInUse({ id: 'one', shots: left }, made, hall!.id);
        const again = normalizePlannedShots(withSceneShots(left, hall!.id, draftShots(hall!), inUse));
        assert.deepEqual(played(source, again, made), all, 'drafted again');
      });

    it('another scene’s Shot with this heading’s name stays out, and no shot takes over another’s', () => {
      const source = `${HALL}\n${ATTIC}`;
      const left = draftShots(parseScript(source).scenes[1]!);
      const attic = left[0]!.sceneId;
      const made = [
        kept('theirs', attic, `${hall!.id}~1`, 1),
        kept('mine', hall!.id, `${hall!.id}~2`, 2),
        kept('older', hall!.id, `${hall!.id}~3`, 3),
      ];
      const inUse = shotIdsInUse({ id: 'one', shots: left }, made, hall!.id);
      const again = shotsForScene(withSceneShots(left, hall!.id, draftShots(hall!), inUse), hall!.id);
      assert.equal(again.length, 2);
      assert.equal(again[1]!.id, `${hall!.id}~2`);
      assert.ok(!made.some(one => one.fromScript!.shotId === again[0]!.id), again[0]!.id);
    });
  });

  it('reads an unmapped cue that is one word of the lead’s name as her (DARA for “Sunny Dara”)', () => {
    const source = [
      'INT. BATHROOM - MORNING',
      '',
      'Steam fills the room.',
      '',
      'DARA',
      'Come here.',
      '',
      'ROB',
      'Make me.',
      '',
    ].join('\n');
    const scene = parseScript(source).scenes[0]!;
    const shots = draftShots(scene);
    const herLine = shots.find(shot => shot.speaker === 'DARA')!;
    const draft = shotSceneDraft({
      shot: herLine,
      scene,
      sceneIndex: 0,
      shotIndex: shots.indexOf(herLine),
      castId: 'dara',
      cast: [
        { id: 'dara', name: 'Sunny Dara' },
        { id: 'rob', name: 'Rob' },
      ],
      // Write it kept her full name; the writer cued her DARA (live 2026-11-20).
      castMap: { 'SUNNY DARA': 'dara', ROB: 'rob' },
      placeMap: undefined,
    });
    const hints = draft.slot.sceneHints ?? '';
    assert.match(hints, /^Sunny Dara and Rob, the two of them together\./);
    assert.doesNotMatch(hints, /Dara and Dara|Dara says/);
    assert.equal(scriptShotOther(hints)?.who, 'rob');
    assert.equal(draft.slot.line, 'Come here.');
  });

  it('reads a cue one letter off a word of the lead’s name as her (DARRA for “Sunny Dara”)', () => {
    const source = ['INT. BATHROOM - DAY', '', 'DARRA', 'Not again...', '', 'ROB', 'Again.', ''].join('\n');
    const scene = parseScript(source).scenes[0]!;
    const shots = draftShots(scene);
    const robLine = shots.find(shot => shot.speaker === 'ROB')!;
    const draft = shotSceneDraft({
      shot: robLine,
      scene,
      sceneIndex: 0,
      shotIndex: shots.indexOf(robLine),
      castId: 'dara',
      cast: [
        { id: 'dara', name: 'Sunny Dara' },
        { id: 'rob', name: 'Rob' },
      ],
      castMap: { 'SUNNY DARA': 'dara', ROB: 'rob' },
      placeMap: undefined,
    });
    const hints = draft.slot.sceneHints ?? '';
    assert.doesNotMatch(hints, /Darra/);
    assert.equal(scriptShotOther(hints)?.who, 'rob');
  });

  it('makes a Scene from a shot: place, beat, the lead’s line, framing, time, confirmed partner', () => {
    const shots = draftShots(kitchen);
    const castMap = { NORA: 'nora', MATEO: 'mateo' };
    const lead = shotSceneDraft({
      shot: shots[1]!,
      scene: kitchen,
      sceneIndex: 0,
      shotIndex: 1,
      castId: 'nora',
      cast,
      castMap,
      placeMap: undefined,
    });
    assert.equal(lead.name, '1B KITCHEN · Dialogue');
    // M6 D7: the line is said during the scene's action, not a beat the engine makes up — hers:
    // on her alone, what he does isn't in the picture (2026-11-07).
    const action = 'Nora pours coffee. Mateo leans in the doorway.';
    assert.deepEqual(lead.slot, {
      id: 'morning',
      label: '1B',
      location: 'kitchen at home',
      // Her line to him, with him in the scene: a two-shot, as his are (2026-11-16).
      sceneHints: `Nora Ortiz and Matéo Ruiz, the two of them together. ${action}`,
      sceneHintsTyped: `Nora Ortiz and Matéo Ruiz, the two of them together. ${action}`,
      poseCamera: { shot: 'waist' },
      poseLook: 'partner',
      // She keeps the left through the scene (2026-11-17).
      poseLead: 'left',
      line: 'Coffee first.',
    });
    assert.equal(lead.partnerCharacterId, 'mateo');

    // The opening wide with the two of them is the scene's master: side by side at one height,
    // so the closer shots cut from it frame each face cleanly (2026-11-18).
    const master = shotSceneDraft({
      shot: shots[0]!,
      scene: kitchen,
      sceneIndex: 0,
      shotIndex: 0,
      castId: 'nora',
      cast,
      castMap,
      placeMap: undefined,
    });
    assert.equal(master.partnerInFrame, true);
    assert.match(master.slot.sceneHints ?? '', /Side by side, their faces at the same height/);
    assert.doesNotMatch(lead.slot.sceneHints ?? '', /Side by side/);

    // His line goes into the beat (the talking clip is hers); a reaction says who reacts.
    const his = shotSceneDraft({
      shot: shots[2]!,
      scene: kitchen,
      sceneIndex: 0,
      shotIndex: 2,
      castId: 'nora',
      cast,
      castMap,
      placeMap: undefined,
    });
    // His line shows him: a two-shot, said so the people count reads two (pose map and prompt).
    assert.equal(
      his.slot.sceneHints,
      `Nora Ortiz and Matéo Ruiz, the two of them together. ${action} Matéo Ruiz says: “You always say that.”`
    );
    assert.equal(his.slot.line, undefined);
    assert.equal(his.partnerInFrame, true);
    // Her own line to him, him in the scene: a two-shot as well (2026-11-16).
    assert.equal(lead.partnerInFrame, true);

    // Unconfirmed names are not used: no partner, the cue as written.
    const unsure = shotSceneDraft({
      shot: shots[2]!,
      scene: kitchen,
      sceneIndex: 0,
      shotIndex: 2,
      castId: 'nora',
      cast,
      castMap: undefined,
      placeMap: undefined,
    });
    assert.equal(unsure.partnerCharacterId, undefined);
    assert.equal(unsure.partnerInFrame, undefined);
    // Still his line shows him: two people, whether or not he is in the Cast (othersInFrame).
    assert.equal(unsure.othersInFrame, true);
    assert.equal(
      unsure.slot.sceneHints,
      `Nora Ortiz and Mateo, the two of them together. ${action} Mateo says: “You always say that.”`
    );
  });

  it('puts the partner in the picture only on shots that show them', () => {
    const shots = draftShots(kitchen);
    const castMap = { NORA: 'nora', MATEO: 'mateo' };
    const draft = (index: number) =>
      shotSceneDraft({
        shot: shots[index]!,
        scene: kitchen,
        sceneIndex: 0,
        shotIndex: index,
        castId: 'nora',
        cast,
        castMap,
        placeMap: undefined,
      });
    const inFrame = shots.map((_, index) => draft(index).partnerInFrame === true);
    // The wide (everyone), her line, his line, her line again, his reaction — him in every one:
    // her lines to him are two-shots too (2026-11-16) — and a two-person headcount where shown.
    assert.deepEqual(
      shots.map(shot => shot.purpose),
      ['establishing', 'dialogue', 'dialogue', 'dialogue', 'reaction']
    );
    assert.deepEqual(inFrame, [true, true, true, true, true]);
    assert.equal(
      resolveDayPoseHeadcount({
        haystack: draft(0).slot.sceneHints!,
        beat: draft(0).slot.sceneHints,
        dayMood: 'everyday',
        allowCompanions: true,
      }),
      2
    );
    assert.deepEqual(scriptShotCompanions('mateo', true), { allowCompanions: true });
    assert.deepEqual(scriptShotCompanions('mateo', undefined), { allowCompanions: false });
    assert.deepEqual(scriptShotCompanions(undefined, true), {});
    // No Cast partner: who else the shot shows decides it.
    assert.deepEqual(scriptShotCompanions(undefined, undefined, false), { allowCompanions: false });
    assert.deepEqual(scriptShotCompanions(undefined, undefined, true), { allowCompanions: true });
  });

  it('reads the place as you set it', () => {
    assert.equal(sceneLocationOf(kitchen, { KITCHEN: 'work' }), 'kitchen at the office');
    assert.equal(sceneLocationOf(rooftop, undefined), 'rooftop, outdoors');
    assert.equal(sceneLocationOf(rooftop, { ROOFTOP: 'home' }), 'rooftop at home');
  });

  it('keeps shots on the script and the link on the Scene through a save', () => {
    const script = createScript({ castId: 'nora', source: SOURCE, id: 's1', now: 1 })!;
    const patch = setScriptShotsPatch({ scripts: [script] }, 's1', [
      { ...draftShots(kitchen)[0]!, madeSceneId: 'scene-1' },
    ])!;
    const stored = normalizeSavedScript(JSON.parse(JSON.stringify(patch.scripts![0])))!;
    assert.equal(stored.shots?.[0]?.madeSceneId, 'scene-1');
    assert.equal(stored.shots?.[0]?.framing, 'full');

    const scene = createScene({
      castId: 'nora',
      name: 'x',
      fromScript: { scriptId: 's1', sceneId: kitchen.id, shotId: 'int-kitchen-morning~1' },
      mood: { partnerCharacterId: 'mateo' },
      now: 1,
    });
    const back = normalizeSavedScene(JSON.parse(JSON.stringify(scene)))!;
    assert.deepEqual(back.fromScript, {
      scriptId: 's1',
      sceneId: kitchen.id,
      shotId: 'int-kitchen-morning~1',
    });
    assert.equal(back.partnerCharacterId, 'mateo');
  });

  // M8 T2: a shot at a place that is a location record is set there.
  it('sets the shot in the location its place resolves to, and keeps its words', () => {
    const shots = draftShots(kitchen);
    const draft = (placeMap: Parameters<typeof shotSceneDraft>[0]['placeMap']) =>
      shotSceneDraft({
        shot: shots[0]!,
        scene: kitchen,
        sceneIndex: 0,
        shotIndex: 0,
        castId: 'nora',
        cast,
        castMap: undefined,
        placeMap,
        locations: [{ id: 'loc-flat', name: "Mateo's flat", aliases: ['kitchen'] }],
      });
    const at = draft(undefined);
    assert.equal(at.slot.locationId, 'loc-flat');
    assert.equal(at.slot.location, 'kitchen');
    // Set to her home instead: no location.
    const home = draft({ KITCHEN: 'home' });
    assert.equal(home.slot.locationId, undefined);
    assert.equal(home.slot.location, 'kitchen at home');
  });

  // M9 T2: a near-right list is fixed, not rebuilt — ids stay put.
  describe('editing a shot list', () => {
    const base = (id: string, extra: Partial<PlannedShot> = {}): PlannedShot => ({
      id,
      sceneId: 's1',
      purpose: 'action',
      framing: 'waist',
      who: ['NORA'],
      seconds: 4,
      ...extra,
    });

    it('moves a shot up or down, never past the ends', () => {
      const list = [base('s1~1'), base('s1~2'), base('s1~3')];
      assert.deepEqual(movedShot(list, 's1~3', -1).map(shot => shot.id), ['s1~1', 's1~3', 's1~2']);
      assert.deepEqual(movedShot(list, 's1~1', -1).map(shot => shot.id), ['s1~1', 's1~2', 's1~3']);
      assert.deepEqual(movedShot(list, 's1~3', 1).map(shot => shot.id), ['s1~1', 's1~2', 's1~3']);
    });

    it('splits a shot: the first keeps its id and Scene, the beat and seconds are shared', () => {
      const list = [
        base('s1~1', { action: 'She opens the door. She steps in. She stops.', seconds: 6, madeSceneId: 'scene-a', priority: 'must' }),
        base('s1~2'),
      ];
      const next = splitShot(list, list, 's1~1');
      assert.deepEqual(
        next.map(shot => [shot.id, shot.action, shot.seconds, shot.madeSceneId, shot.priority]),
        [
          ['s1~1', 'She opens the door. She steps in.', 3, 'scene-a', 'must'],
          ['s1~3', 'She stops.', 3, undefined, 'must'],
          ['s1~2', undefined, 4, undefined, undefined],
        ]
      );
      // One sentence: the second starts empty; a line is shared the same way.
      assert.equal(splitShot([base('s1~1', { action: 'She waits' })], [base('s1~1', { action: 'She waits' })], 's1~1')[1]!.action, undefined);
      const line = base('s1~1', { line: 'Coffee first. Always.', speaker: 'NORA' });
      assert.deepEqual(
        splitShot([line], [line], 's1~1').map(shot => [shot.line, shot.speaker]),
        [
          ['Coffee first.', 'NORA'],
          ['Always.', 'NORA'],
        ]
      );
    });

    it('merges a shot into the one before it, or says why not', () => {
      const list = [
        base('s1~1', { action: 'She sits.', seconds: 3 }),
        base('s1~2', { action: 'She reads.', seconds: 5, madeSceneId: 'scene-b', priority: 'must', who: ['MATEO'] }),
      ];
      const merged = mergedShot(list, 's1~2');
      assert.ok('shots' in merged);
      assert.deepEqual(merged.shots, [
        base('s1~1', { action: 'She sits. She reads.', seconds: 8, madeSceneId: 'scene-b', priority: 'must', who: ['NORA', 'MATEO'] }),
      ]);
      assert.deepEqual(mergedShot(list, 's1~1'), { refused: 'There is no shot before it to merge into.' });
      const bothMade = [base('s1~1', { madeSceneId: 'a' }), base('s1~2', { madeSceneId: 'b' })];
      assert.match((mergedShot(bothMade, 's1~2') as { refused: string }).refused, /Both shots are made already/);
      const twoVoices = [
        base('s1~1', { line: 'Hi.', speaker: 'NORA' }),
        base('s1~2', { line: 'Hello.', speaker: 'MATEO' }),
      ];
      assert.match((mergedShot(twoVoices, 's1~2') as { refused: string }).refused, /Different people/);
    });

    it('keeps a priority through the stored list', () => {
      assert.deepEqual(
        normalizePlannedShots([base('s1~1', { priority: 'nice' }), { ...base('s1~2'), priority: 'urgent' }])?.map(
          shot => shot.priority
        ),
        ['nice', undefined]
      );
    });
  });
});

describe('a shot of the lead alone', () => {
  it('leaves out the sentences led by someone else, never all of it', () => {
    const text =
      'Sunlight slants through the windows as Lena wipes a counter. Rob leans against the doorway, arms crossed, watching her.';
    assert.equal(
      withoutOthersSentences(text, ['Rob Hale', 'ROB']),
      'Sunlight slants through the windows as Lena wipes a counter.'
    );
    assert.equal(withoutOthersSentences('Rob and Lena laugh.', ['Rob']), 'Rob and Lena laugh.');
    assert.equal(withoutOthersSentences('Rob waves.', ['Rob']), 'Rob waves.');
    assert.equal(withoutOthersSentences(text, []), text);
    assert.equal(
      withoutOthersSentences('Lena sips. Robin hums.', ['Rob']),
      'Lena sips. Robin hums.'
    );
  });

  it('looks at them out of frame (live 2026-11-11: she was drawn twice across the table)', () => {
    assert.equal(
      withoutOthersSentences(
        'Oriel looks down at their hands, then back up at Partner, her expression turning playful.',
        ['Partner', 'PARTNER']
      ),
      'Oriel looks down at their hands, then back up at someone out of frame, her expression turning playful.'
    );
    // Their things stay theirs; a name inside another word is not them.
    assert.equal(
      withoutOthersSentences('She glances at Rob’s glass. She waves to Robin.', ['Rob']),
      'She glances at Rob’s glass. She waves to Robin.'
    );
  });
});

describe('another place in the background', () => {
  const places = ['SEASIDE TOWN', 'SALT & SEA CAFÉ', 'BEACH'];
  it('is left out of a shot set somewhere else; this place, and going there, are kept', () => {
    const beat =
      'Lena walks along the damp shore. Behind her, the café’s faded sign flickers in the distance.';
    assert.equal(withoutOtherPlaces(beat, 'BEACH', places), 'Lena walks along the damp shore.');
    const going = 'She walks from the café down to the beach.';
    assert.equal(withoutOtherPlaces(going, 'BEACH', places), going);
    const here = 'Behind her, the café’s espresso machine hisses.';
    assert.equal(withoutOtherPlaces(here, 'SALT & SEA CAFÉ', places), here);
    assert.equal(withoutOtherPlaces(beat, 'BEACH', []), beat);
  });
});

describe('a voice heard, not seen (V.O., O.S.)', () => {
  const call = parseScript(
    [
      'INT. FLAT - NIGHT',
      '',
      'Nora holds the phone to her ear.',
      '',
      'NORA',
      'Where are you?',
      '',
      'MATEO (V.O.)',
      'Still at the station.',
      '',
      'NORA (O.S.)',
      'Come home.',
      '',
    ].join('\n')
  ).scenes[0]!;
  const castMap = { NORA: 'nora', MATEO: 'mateo' };

  it('is shot on who hears it, not on the speaker', () => {
    const shots = draftShots(call).filter(shot => shot.purpose === 'dialogue');
    assert.deepEqual(
      shots.map(shot => [shot.speaker, shot.who.join('+'), shot.offscreen ?? false]),
      [
        ['NORA', 'NORA', false],
        ['MATEO', 'NORA', true],
        ['NORA', 'MATEO', true],
      ]
    );
  });

  it('is said over her alone — his line read in his voice; hers off screen is her voice-over', () => {
    const shots = draftShots(call).filter(shot => shot.purpose === 'dialogue');
    const his = shotSceneDraft({ shot: shots[1]!, scene: call, sceneIndex: 0, shotIndex: 2, castId: 'nora', cast, castMap, placeMap: undefined });
    assert.match(his.slot.sceneHints ?? '', /Matéo Ruiz says: “Still at the station\.” Matéo Ruiz is heard, not seen\./);
    assert.equal(his.partnerInFrame, undefined);
    const hers = shotSceneDraft({ shot: shots[2]!, scene: call, sceneIndex: 0, shotIndex: 3, castId: 'nora', cast, castMap, placeMap: undefined });
    assert.equal(hers.slot.narration, 'Come home.');
    assert.equal(hers.slot.line, undefined);
  });

  it('is marked the same in a draft planned another way (the LLM’s)', () => {
    const planned = [
      { id: 'a', sceneId: call.id, purpose: 'dialogue' as const, framing: 'waist' as const, who: ['MATEO'], line: 'Still at the station.', speaker: 'MATEO', seconds: 3 },
      { id: 'b', sceneId: call.id, purpose: 'dialogue' as const, framing: 'waist' as const, who: ['NORA'], line: 'Where are you?', speaker: 'NORA', seconds: 3 },
    ];
    const marked = withOffscreenLines(planned, call);
    assert.deepEqual(marked.map(shot => [shot.who.join('+'), shot.offscreen ?? false]), [['NORA', true], ['NORA', false]]);
  });
});

describe('a line said during what someone does', () => {
  it('takes the first action where someone acts, not the scene’s atmosphere', () => {
    const scene = parseScript(
      [
        'INT. SALT & SAVE CAFÉ - NIGHT',
        '',
        'The café glows warm under string lights. Salt air lingers in the air like a ghost’s sigh.',
        '',
        'Nora wipes the counter, slowly.',
        '',
        'MATEO',
        'It wasn’t always like this.',
        '',
      ].join('\n')
    ).scenes[0]!;
    const shot = draftShots(scene).find(entry => entry.purpose === 'dialogue')!;
    const made = shotSceneDraft({ shot, scene, sceneIndex: 0, shotIndex: 1, castId: 'nora', cast, castMap: { NORA: 'nora', MATEO: 'mateo' }, placeMap: undefined });
    assert.match(made.slot.sceneHints ?? '', /Nora wipes the counter/);
    assert.doesNotMatch(made.slot.sceneHints ?? '', /glows warm/);
  });
});

describe('a line shot is at its own moment (2026-11-11 live run)', () => {
  it('takes the action written last before the line, and how it is said', () => {
    // The overnight Short's kitchen: every shot read "stirs her coffee".
    const scene = parseScript(
      [
        'INT. KITCHEN - MORNING',
        '',
        'Oriel stirs her coffee, the spoon clinking against the mug. She stares across the table.',
        '',
        'PARTNER',
        '(looking at their phone)',
        'I thought we could go to the museum today.',
        '',
        'ORIEL',
        '(sharply)',
        'Again?',
        '',
        'Oriel rolls her eyes, sips her coffee.',
        '',
        'ORIEL',
        'We went last week.',
        '',
      ].join('\n')
    ).scenes[0]!;
    const shots = draftShots(scene);
    const cast = [{ id: 'oriel', name: 'Oriel' }];
    const draftOf = (line: string) =>
      shotSceneDraft({
        shot: shots.find(shot => shot.line === line)!,
        scene,
        sceneIndex: 0,
        shotIndex: 1,
        castId: 'oriel',
        cast,
        castMap: { ORIEL: 'oriel' },
        placeMap: undefined,
      }).slot.sceneHints;
    assert.match(draftOf('Again?')!, /^Oriel stirs her coffee.*Manner: sharply\.$/);
    assert.match(draftOf('We went last week.')!, /^Oriel rolls her eyes, sips her coffee\.$/);
    assert.match(
      draftOf('I thought we could go to the museum today.')!,
      /Partner says: “I thought we could go to the museum today\.” Partner, looking at their phone\.$/
    );
  });
});

describe('a shot with nobody in it is the place alone (2026-11-11)', () => {
  const names = ['ORIEL', 'Oriel', 'PARTNER', 'Partner'];
  it('is an establishing, action or insert shot whose action names no one', () => {
    assert.equal(shotShowsNobody({ purpose: 'establishing', action: 'Rain streaks down the window like wet brushstrokes.' }, names), true);
    assert.equal(shotShowsNobody({ purpose: 'insert', action: 'A kettle starts to whistle.' }, names), true);
  });
  it('is never a line, a reaction, or an action with someone in it', () => {
    assert.equal(shotShowsNobody({ purpose: 'establishing', action: 'Oriel stirs her coffee.' }, names), false);
    assert.equal(shotShowsNobody({ purpose: 'action', action: 'She stares out at the rain.' }, names), false);
    assert.equal(shotShowsNobody({ purpose: 'establishing', action: 'A couple walks past.' }, names), false);
    assert.equal(shotShowsNobody({ purpose: 'dialogue', line: 'Hi.' }, names), false);
    assert.equal(shotShowsNobody({ purpose: 'reaction' }, names), false);
    assert.equal(shotShowsNobody({ purpose: 'establishing' }, names), false);
  });
  it('makes the shot’s Scene place-only, and the flag survives being stored', () => {
    const scene = parseScript('INT. KITCHEN - MORNING\n\nRain streaks down the window.\n\nORIEL\nMorning.\n').scenes[0]!;
    const [wide] = draftShots(scene);
    const draft = shotSceneDraft({ shot: wide!, scene, sceneIndex: 0, shotIndex: 0, castId: 'oriel', cast: [{ id: 'oriel', name: 'Oriel' }], castMap: { ORIEL: 'oriel' }, placeMap: undefined });
    assert.equal(draft.slot.placeOnly, true);
    assert.equal(normalizeSavedScene({ id: 'a', castId: 'oriel', name: 'A', slot: draft.slot, takes: [], createdAt: 1, updatedAt: 1 })?.slot.placeOnly, true);
  });
});



describe('a phone call and a stand-in partner (2026-11-11 live Short)', () => {
  const cast = [{ id: 'oriel', name: 'Oriel' }];
  // The writer's own cues: a voice named only "V.O. (PHONE)", and a partner called PARTNER.
  const bookshop = parseScript(
    [
      'INT. COZY BOOKSHOP - DAY',
      '',
      'ORIEL wanders through the store, rainwater dripping from her coat.',
      '',
      'V.O. (PHONE)',
      'Hey, babe. Where are you?',
      '',
      'ORIEL',
      '(looking around)',
      "I'm here. You're not far behind me, right?",
      '',
      "Oriel turns towards the sound of her partner's voice but doesn't see them yet.",
      '',
      'V.O. (PHONE)',
      "Yeah, I see you now. I'm by the travel books.",
      '',
    ].join('\n')
  ).scenes[0]!;
  const dining = parseScript(
    [
      'INT. INTIMATE DINING ROOM - EVENING',
      '',
      'Oriel and her partner sit side by side at a small table.',
      '',
      'ORIEL',
      'What a day.',
      '',
      'PARTNER',
      '(smiling)',
      'You have a knack for finding them.',
      '',
    ].join('\n')
  ).scenes[0]!;
  const draftOf = (scene: typeof bookshop, index: number) =>
    shotSceneDraft({
      shot: draftShots(scene)[index]!,
      scene,
      sceneIndex: 0,
      shotIndex: index,
      castId: 'oriel',
      cast,
      castMap: { ORIEL: 'oriel' },
      placeMap: undefined,
    });

  it('reads a cue that is only a tag as a voice heard, not seen', () => {
    assert.equal(isOffscreenCue({ speaker: 'V.O.', extension: 'PHONE' }), true);
    assert.equal(isOffscreenCue({ speaker: 'MOM', extension: 'ON THE PHONE' }), true);
    assert.equal(isOffscreenCue({ speaker: 'MATEO', extension: "V.O.; CONT'D" }), true);
    assert.equal(isOffscreenCue({ speaker: 'MATEO', extension: "CONT'D" }), false);
    assert.deepEqual([...offscreenOnlySpeakers(bookshop)], ['V.O.']);
  });

  it('keeps her alone in the bookshop: nobody but her in the wide, the voice on her', () => {
    const shots = draftShots(bookshop);
    assert.deepEqual(shots[0]!.who, ['ORIEL']);
    assert.ok(shots.every(shot => !shot.who.includes('V.O.')));
    const voice = draftOf(bookshop, shots.findIndex(shot => shot.speaker === 'V.O.'));
    assert.equal(voice.othersInFrame, false);
    assert.match(voice.slot.sceneHints ?? '', /Voice says: “Hey, babe\. Where are you\?” Voice is heard, not seen\./);
    assert.doesNotMatch(voice.slot.sceneHints ?? '', /V\.o\.|together/);
    for (let index = 0; index < shots.length; index += 1) {
      assert.equal(draftOf(bookshop, index).othersInFrame, false, `shot ${index}`);
    }
  });

  it('says which written scenes show anyone but her', () => {
    assert.equal(sceneShowsOthers(bookshop, ['ORIEL']), false);
    assert.equal(sceneShowsOthers(dining, ['ORIEL']), true);
    const together = parseScript('INT. CAFE - DAY\n\nOriel and Rob sit together by the window.\n').scenes[0]!;
    assert.equal(sceneShowsOthers(together, ['ORIEL']), true);
  });

  it('shows the stand-in partner with her on his line and in the wide', () => {
    const shots = draftShots(dining);
    const wide = draftOf(dining, 0);
    assert.equal(wide.othersInFrame, true);
    assert.match(wide.slot.sceneHints ?? '', /^Oriel and Oriel’s partner, the two of them together\./);
    const his = draftOf(dining, shots.findIndex(shot => shot.speaker === 'PARTNER'));
    assert.equal(his.othersInFrame, true);
    const hers = draftOf(dining, shots.findIndex(shot => shot.speaker === 'ORIEL'));
    assert.equal(hers.othersInFrame, false);
    assert.deepEqual(scriptShotCompanions(hers.partnerCharacterId, hers.partnerInFrame, hers.othersInFrame), {
      allowCompanions: false,
    });
  });
});

describe('a stranger called Mr. is named whole and introduced (2026-11-11 s9 run)', () => {
  const cast = [{ id: 'oriel', name: 'Oriel' }];
  // The s9 bookshop: the prompt read "the two people — Oriel and Mr." and the shop owner got a
  // man in his forties; only the second shot said he was elderly.
  const shop = parseScript(
    [
      'INT. COZY BOOKSHOP - DAY',
      '',
      'ORIEL stands by the worn wooden counter, a well-loved hardcover in her hands. Her eyes sparkle as she reads the back cover.',
      '',
      'MR. HARRIS, an elderly man with twinkling eyes and a bow tie, looks over his glasses at her from behind the counter.',
      '',
      'MR. HARRIS',
      'Find something interesting?',
      '',
      'ORIEL',
      'Maybe.',
      '',
    ].join('\n')
  ).scenes[0]!;
  const draftOf = (index: number) =>
    shotSceneDraft({
      shot: draftShots(shop)[index]!,
      scene: shop,
      sceneIndex: 0,
      shotIndex: index,
      castId: 'oriel',
      cast,
      castMap: { ORIEL: 'oriel' },
      placeMap: undefined,
    });

  it('writes a cue as a name, without the full stop', () => {
    assert.equal(cueAsName('MR. HARRIS'), 'Mr Harris');
    assert.equal(cueAsName('DR. LENA VOSS'), 'Dr Lena Voss');
    assert.equal(cueAsName('JEAN-LUC'), 'Jean-Luc');
    assert.equal(cueAsName('MATEO'), 'Mateo');
    assert.equal(cueAsName('Ellie McDonald'), 'Ellie McDonald');
    assert.equal(cueAsName('Mr. Harris'), 'Mr Harris');
  });

  it('finds how the script introduces them, wherever in the scene', () => {
    assert.equal(introLabel('MR. HARRIS', shop), ' (an elderly man)');
    assert.equal(introLabel('ORIEL', shop), '');
    assert.equal(introLabel('', shop), '');
  });

  it('gives every shot of him the same name and introduction, and the stand-in reads both', () => {
    const shots = draftShots(shop);
    const withHim = shots
      .map((_, index) => draftOf(index))
      .filter(draft => /together/.test(draft.slot.sceneHints ?? ''));
    assert.ok(withHim.length > 0);
    for (const draft of withHim) {
      const hints = draft.slot.sceneHints ?? '';
      assert.match(hints, /^Oriel and Mr Harris \(an elderly man\), the two of them together\./);
      assert.doesNotMatch(hints, /\bMR?\.\s/i);
      assert.deepEqual(scriptShotOther(hints), { who: 'mr harris', noun: 'man', elderly: true });
    }
  });

  it('still reads a shot saved before, with the full stop', () => {
    assert.deepEqual(
      scriptShotOther('Oriel and Mr. harris, the two of them together. ORIEL stands by the counter.'),
      { who: 'mr harris', noun: null, elderly: false }
    );
  });
});

describe('her own line’s manner names no one (2026-11-12, s11 2C twinned)', () => {
  const corner = parseScript(
    [
      'INT. CRAMPED CORNER - DAY',
      '',
      'Oriel kneels in front of a low bookshelf.',
      '',
      'She pulls out a thin, worn book and examines it, then puts it back.',
      '',
      'ORIEL',
      '(sighs)',
      'Not quite...',
      '',
    ].join('\n')
  ).scenes[0]!;

  it('says how she says it without her name beside "She"', () => {
    const shots = draftShots(corner);
    const index = shots.findIndex(shot => shot.line);
    assert.ok(index >= 0);
    const hints =
      shotSceneDraft({
        shot: shots[index]!,
        scene: corner,
        sceneIndex: 0,
        shotIndex: index,
        castId: 'oriel',
        cast: [{ id: 'oriel', name: 'Oriel' }],
        castMap: { ORIEL: 'oriel' },
        placeMap: undefined,
      }).slot.sceneHints ?? '';
    assert.match(hints, /Manner: sighs\./);
    assert.doesNotMatch(hints, /Oriel, sighs/);
  });
});

describe('her line while she touches him (a two-shot)', () => {
  // The flagship (2026-11-15): "hugs him" and "her head on his shoulder" were drafted as her
  // alone — the engine drew a stranger from behind, and her twice, in his place.
  const source = [
    'INT. JASON\'S APARTMENT - NIGHT',
    '',
    'Oriel sets the box down and hugs him.',
    '',
    'ORIEL',
    "Yes. That's my answer. Yes.",
    '',
    'JASON',
    "It's leaning toward you.",
    '',
    'Oriel pours herself a glass of water.',
    '',
    'ORIEL',
    'Thirsty.',
    '',
  ].join('\n');
  const scene = parseScript(source).scenes[0]!;
  const people = [
    { id: 'oriel', name: 'Oriel' },
    { id: 'jason', name: 'Jason' },
  ];
  const draft = (index: number) =>
    shotSceneDraft({
      shot: draftShots(scene)[index]!,
      scene,
      sceneIndex: 8,
      shotIndex: index,
      castId: 'oriel',
      cast: people,
      castMap: { ORIEL: 'oriel', JASON: 'jason' },
      placeMap: undefined,
    });
  it('shows them both; her line stays hers', () => {
    const shots = draftShots(scene);
    const yes = shots.findIndex(shot => shot.line?.startsWith('Yes.'));
    const hug = draft(yes);
    assert.equal(hug.partnerInFrame, true);
    assert.match(hug.slot.sceneHints ?? '', /^Oriel and Jason, the two of them together\. .*hugs him/);
    assert.equal(hug.slot.line, "Yes. That's my answer. Yes.");
    // His line on the two-shot is his to say (the flagship's were silent mouths, 2026-11-15).
    const his = draft(shots.findIndex(shot => shot.line === "It's leaning toward you."));
    assert.equal(his.partnerInFrame, true);
    assert.equal(his.slot.partnerLine, "It's leaning toward you.");
    assert.equal(his.slot.line, undefined);
    assert.equal(hug.slot.partnerLine, undefined);
    // Her line with a glass, him in the scene: a two-shot too (2026-11-16).
    const water = draft(shots.findIndex(shot => shot.line === 'Thirsty.'));
    assert.equal(water.partnerInFrame, true);
    // The two of them talk to each other, not to the lens; her alone is turned to him just off
    // frame (2026-11-16).
    assert.equal(his.slot.poseLook, 'partner');
    assert.equal(water.slot.poseLook, 'partner');
  });
});

describe('her line to him is a two-shot only when he is there (the flagship, 2026-11-16)', () => {
  it('heard only (O.S.): her line stays on her alone', () => {
    const source = [
      'INT. HALLWAY - NIGHT',
      '',
      'Oriel stands at the door.',
      '',
      'JASON (O.S.)',
      'Are you coming?',
      '',
      'ORIEL',
      'In a minute.',
      '',
    ].join('\n');
    const scene = parseScript(source).scenes[0]!;
    const shots = draftShots(scene);
    const index = shots.findIndex(shot => shot.line === 'In a minute.');
    const her = shotSceneDraft({
      shot: shots[index]!,
      scene,
      sceneIndex: 0,
      shotIndex: index,
      castId: 'oriel',
      cast: [
        { id: 'oriel', name: 'Oriel' },
        { id: 'jason', name: 'Jason' },
      ],
      castMap: { ORIEL: 'oriel', JASON: 'jason' },
      placeMap: undefined,
    });
    assert.notEqual(her.partnerInFrame, true);
  });
});

describe('a shot that pairs the lead with herself (written before 2026-11-20)', () => {
  it('names her partner instead, or drops the pairing, and leaves every other shot alone', async () => {
    const { withoutSelfPair, scriptShotOther } = await import('./script-shot-other');
    const shot =
      'Sunny Dara and Dara, the two of them together. Dara leans against the edge of the bathtub. Dara says: “Don’t you dare.”';
    const fixed = withoutSelfPair(shot, 'Sunny Dara', 'Rob');
    assert.equal(
      fixed,
      'Sunny Dara and Rob, the two of them together. Dara leans against the edge of the bathtub. Dara says: “Don’t you dare.”'
    );
    assert.equal(scriptShotOther(fixed)?.who, 'rob');
    // A slip of her name too ("Darra"); no partner: the pairing goes.
    assert.equal(
      withoutSelfPair('Sunny Dara and Darra, the two of them together. She kneels on the tiles.', 'Sunny Dara', null),
      'She kneels on the tiles.'
    );
    // Someone else, or another lead, stays as written.
    const other = 'Sunny Dara and Rob, the two of them together. Steam rises.';
    assert.equal(withoutSelfPair(other, 'Sunny Dara', 'Rob'), other);
    const elderly = 'Nora and Elderly man, the two of them together. He hands her a book.';
    assert.equal(withoutSelfPair(elderly, 'Nora', 'Mateo'), elderly);
    assert.equal(withoutSelfPair(shot, 'Nora', 'Mateo'), shot);
  });
});

describe('#981: a new planned shot does not take over a removed shot’s cut settings', () => {
  const two = () => draftShots(kitchen).slice(0, 2);
  const toKeyed = (shots: readonly PlannedShot[]): KeyedShot[] =>
    shots.map(shot => ({
      key: `script:${animaticShotKey(shot.id)}`,
      title: shot.id,
      url: `/${shot.id}.png`,
      kind: 'still' as const,
      stillDurationSec: shot.seconds,
    }));

  it('a removed shot hidden, lengthened, or moved in a saved cut is not taken over by a new shot', () => {
    const initial = two();
    const removed = initial[1]!;
    const removedKey = `script:${animaticShotKey(removed.id)}`;
    const edits: CutShotEdits = {
      order: [removedKey, `script:${animaticShotKey(initial[0]!.id)}`],
      shots: {
        [removedKey]: { include: false, holdSec: 9 },
      },
    };
    const cut = { options: { shotEdits: edits } };
    const { next: fewer } = removePlannedShotAt(initial, removed.id);
    const added = addedShot(fewer, kitchen, cutReservedShotKeys(cut));
    assert.notEqual(added.id, removed.id);
    const applied = applyCutShotEdits(toKeyed([...fewer, added]), edits);
    const found = applied.find(shot => shot.key === `script:${animaticShotKey(added.id)}`);
    assert.ok(found, 'new shot must show (not be hidden)');
    assert.equal(found.holdSec, undefined, 'new shot has no cut hold override');
    assert.equal(applied[applied.length - 1]?.key, `script:${animaticShotKey(added.id)}`, 'new shot stays in its own place');
  });

  it('reserves keys used by copies (~2), multi-script cuts (@<script>), and saved versions', () => {
    const initial = two();
    const removed = initial[1]!;
    const removedKey = `script:${animaticShotKey(removed.id)}`;
    const { next: fewer } = removePlannedShotAt(initial, removed.id);

    const copyCut = {
      options: { shotEdits: { shots: { [`${removedKey}~2`]: { include: false, holdSec: 7 } } } },
    };
    assert.notEqual(addedShot(fewer, kitchen, cutReservedShotKeys(copyCut)).id, removed.id);

    const multiScriptCut = {
      options: { shotEdits: { shots: { [`${removedKey}@script-b`]: { include: false } } } },
    };
    assert.notEqual(addedShot(fewer, kitchen, cutReservedShotKeys(multiScriptCut)).id, removed.id);

    const versionCut = {
      options: {},
      versions: [
        {
          options: {
            shotEdits: {
              order: [removedKey],
              shots: { [removedKey]: { holdSec: 11 } },
            },
          },
        },
      ],
    };
    assert.notEqual(addedShot(fewer, kitchen, cutReservedShotKeys(versionCut)).id, removed.id);

    for (const matched of [
      { options: { matchToKey: removedKey } },
      { options: {}, versions: [{ options: { matchToKey: removedKey } }] },
    ])
      assert.notEqual(addedShot(fewer, kitchen, cutReservedShotKeys(matched)).id, removed.id);
  });

  it('the second half of a split shot has a name of its own too', () => {
    const initial = two();
    const removed = initial[1]!;
    const cut = {
      options: { shotEdits: { shots: { [`script:${animaticShotKey(removed.id)}`]: { include: false } } } },
    };
    const { next: fewer } = removePlannedShotAt(initial, removed.id);
    const halves = splitShot(fewer, fewer, fewer[0]!.id, cutReservedShotKeys(cut));
    assert.equal(halves.length, 2);
    assert.notEqual(halves[1]!.id, removed.id);
  });

  it('Undo of the removal gives the old shot back with its settings', () => {
    const initial = two();
    const removed = initial[1]!;
    const removedKey = `script:${animaticShotKey(removed.id)}`;
    const edits: CutShotEdits = {
      order: [removedKey, `script:${animaticShotKey(initial[0]!.id)}`],
      shots: { [removedKey]: { holdSec: 9 } },
    };
    const { next: fewer, index } = removePlannedShotAt(initial, removed.id);
    const added = addedShot(fewer, kitchen, cutReservedShotKeys({ options: { shotEdits: edits } }));
    const restored = restorePlannedShotAt([...fewer, added], removed, index);
    assert.equal(restored[1]?.id, removed.id);
    const applied = applyCutShotEdits(toKeyed(restored), edits);
    assert.equal(applied[0]?.key, removedKey);
    assert.equal(applied[0]?.holdSec, 9);
  });

  it('with no cut at all, shot names stay exactly as today', () => {
    const initial = two();
    const { next: fewer } = removePlannedShotAt(initial, initial[1]!.id);
    assert.equal(addedShot(fewer, kitchen, cutReservedShotKeys(undefined)).id, initial[1]!.id);
    assert.equal(addedShot(fewer, kitchen, cutReservedShotKeys({})).id, initial[1]!.id);
  });
});
