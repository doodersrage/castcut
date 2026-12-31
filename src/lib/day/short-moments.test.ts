import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseScript } from '../script/parse';
import type { DayToolCache } from '../play/settings';
import { dayAsShort } from './day-as-short';
import { createScene, type SavedScene } from './scenes';
import { draftShots } from './script-shots';
import { shortMomentHasMore, shortMomentsOf, shortSlotOrder } from './short-moments';

const day = {
  stillsCharacterId: 'mara',
  dayLength: 4,
  slots: [
    { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee by the window', line: 'Coffee first.' },
    { id: 'afternoon', label: 'Afternoon', location: 'beach', sceneHints: 'walks along the water' },
    { id: 'evening', label: 'Evening' },
    { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reads in bed' },
  ],
  stills: [{ slotId: 'morning', promptId: 'p-m', imageUrl: '/m.png', status: 'completed' }],
} as unknown as DayToolCache;

describe('a Short’s moments from its script (Step 5a)', () => {
  it('reads today’s short as one-shot scenes: its line, its Scene, the kept still, the board moment', () => {
    const short = dayAsShort({ day, castId: 'mara', leadName: 'Mara', now: 1000 })!;
    const moments = shortMomentsOf({ ...short.script, shots: short.shots }, short.scenes);
    assert.deepEqual(
      moments.map(moment => moment.heading),
      ['INT. KITCHEN - MORNING', 'EXT. BEACH - DAY', 'INT. BEDROOM - NIGHT']
    );
    const [morning, beach] = moments;
    assert.deepEqual(morning!.action, ['pours coffee by the window']);
    assert.deepEqual(morning!.lines, [{ speaker: 'MARA', text: 'Coffee first.' }]);
    assert.equal(morning!.shots.length, 1);
    assert.equal(morning!.shots[0]!.scene?.fromDaySlot, 'morning');
    assert.equal(morning!.shots[0]!.kept?.imageUrl, '/m.png');
    assert.equal(morning!.rendered, 1);
    assert.equal(morning!.daySlot, 'morning');
    assert.equal(beach!.rendered, 0);
    assert.deepEqual(beach!.lines, []);
    assert.deepEqual(beach!.loose, []);
  });

  it('a Shot that another scene’s planned shot names is that scene’s, whatever its own link says', () => {
    const source = 'EXT. PIER - DAY\n\nONE waits.\n\nMARA\nHere.\n\nEXT. HARBOUR - DAY\n\nTWO waits.\n\nMARA\nThere.\n';
    const [first, second] = parseScript(source).scenes;
    const shots = [first!, second!].flatMap(scene =>
      draftShots(scene).map((shot, at) => ({ ...shot, madeSceneId: `${scene.id}-${at}` }))
    );
    // All linked to the second scene, as an older copy of the first one's Shots has it.
    const shot = (id: string, shotId: string) =>
      createScene({ castId: 'mara', name: id, id, fromScript: { scriptId: 'one', sceneId: second!.id, shotId }, now: 10 });
    const made = [...shots.map(one => shot(one.madeSceneId, one.id)), shot('replanned', 'gone')];
    const moments = shortMomentsOf({ id: 'one', source, shots }, made);
    assert.ok(shots.length >= 4);
    assert.deepEqual(
      moments.map(moment => [moment.shots.map(entry => entry.scene?.id), moment.loose.map(one => one.id)]),
      [first!, second!].map((scene, at) => [
        shots.filter(one => one.sceneId === scene.id).map(one => one.madeSceneId),
        at ? ['replanned'] : [],
      ])
    );
    // A planned shot of a scene the script no longer has names nothing: the Shot's own link counts.
    const left = shots.map(one => (one.sceneId === first!.id ? { ...one, sceneId: 'gone' } : one));
    const loose = shortMomentsOf({ id: 'one', source, shots: left }, made)[1]!.loose.map(one => one.id);
    assert.deepEqual(loose, [...shots.filter(one => one.sceneId === first!.id).map(one => one.madeSceneId), 'replanned']);
  });

  describe('a card’s own Shot that no planned shot names', () => {
    const source = 'EXT. PIER - DAY\n\nONE waits.\n\nMARA\nHere.\n\nEXT. HARBOUR - DAY\n\nTWO waits.\n\nMARA\nThere.\n';
    const [first, second] = parseScript(source).scenes.map(scene => scene.id) as [string, string];
    /** `[Shot, the scene the script plans it in, the scene its own link says]`; a card's Shot: no plan. */
    const cardsOf = (made: Array<[id: string, planned: string | null, link: string]>) =>
      shortMomentsOf(
        {
          id: 'one',
          source,
          shots: made.flatMap(([id, planned]) => (planned ? [{ id: `shot-${id}`, sceneId: planned, madeSceneId: id } as never] : [])),
        },
        made.map(([id, planned, sceneId]) =>
          createScene({
            castId: 'mara',
            name: id,
            id,
            ...(planned ? {} : { fromDaySlot: id as never }),
            fromScript: { scriptId: 'one', sceneId, shotId: planned ? `shot-${id}` : `${sceneId}-card` },
            now: 10,
          })
        )
      ).map(moment => moment.daySlot ?? null);

    it('goes with the planned Shots that say the same scene, wherever the script has those now', () => {
      assert.deepEqual(cardsOf([['a', first, 'old'], ['b', first, 'old'], ['morning', null, 'old']]), ['morning', null]);
    });
    it('goes by its own link when those are in two scenes', () => {
      assert.deepEqual(cardsOf([['a', first, second], ['b', second, second], ['morning', null, second]]), [null, 'morning']);
      assert.deepEqual(cardsOf([['a', second, first], ['b', first, first], ['c', second, first], ['morning', null, first]]), ['morning', null]);
    });
    it('goes by its own link when nothing else says that scene', () => {
      assert.deepEqual(cardsOf([['a', first, first], ['morning', null, second]]), [null, 'morning']);
    });
    it('goes to the other scene when two changed places', () => {
      assert.deepEqual(
        cardsOf([['a', second, first], ['morning', null, first], ['b', first, second], ['night', null, second]]),
        ['night', 'morning']
      );
    });
  });

  it('reads a scene with two speakers and several shots, each shot its own Scene', () => {
    const source = [
      'Title: Rooftop',
      '',
      'EXT. ROOFTOP - NIGHT',
      '',
      'Mara leans on the rail. Theo brings two cups.',
      '',
      'THEO',
      '(quietly)',
      'You came.',
      '',
      'MARA',
      'I said I would.',
      '',
      'NARRATOR (V.O.)',
      'She almost didn’t.',
      '',
    ].join('\n');
    const scene = parseScript(source).scenes[0]!;
    const shots = draftShots(scene).map((shot, index) => ({
      ...shot,
      ...(index < 2 ? { madeSceneId: `s-${index}` } : {}),
    }));
    assert.ok(shots.length >= 3);
    const fromScript = (index: number) => ({ scriptId: 'roof', sceneId: scene.id, shotId: shots[index]!.id });
    const made: SavedScene[] = [0, 1].map(index => ({
      ...createScene({ castId: 'mara', name: `Shot ${index + 1}`, id: `s-${index}`, fromScript: fromScript(index), now: 10 }),
      takes: [{ id: `t-${index}`, imageUrl: `/r${index}.png`, at: 20 }],
      keptTakeId: `t-${index}`,
    })) as SavedScene[];
    // The third shot found by the Scene's own link (its shot lost its madeSceneId).
    const third = { ...createScene({ castId: 'mara', name: 'Shot 3', id: 's-2', fromScript: fromScript(2), now: 11 }) };
    // A Scene of this scene no planned shot points at (re-planned away): listed, not dropped.
    const loose = createScene({
      castId: 'mara',
      name: 'Old shot',
      id: 's-old',
      fromScript: { scriptId: 'roof', sceneId: scene.id, shotId: 'gone' },
      now: 12,
    });
    // Another script's Scene is not this short's.
    const other = createScene({ castId: 'mara', name: 'Else', id: 's-x', fromScript: { scriptId: 'other', sceneId: scene.id, shotId: shots[0]!.id }, now: 13 });
    const [moment] = shortMomentsOf({ id: 'roof', source, shots }, [...made, third, loose, other]);
    assert.ok(moment);
    assert.deepEqual(moment.speakers, ['THEO', 'MARA', 'NARRATOR']);
    assert.deepEqual(moment.lines, [
      { speaker: 'THEO', text: 'You came.', how: 'quietly' },
      { speaker: 'MARA', text: 'I said I would.' },
      { speaker: 'NARRATOR', text: 'She almost didn’t.', offscreen: true },
    ]);
    assert.equal(moment.dayPart, 'night');
    assert.equal(moment.shots.length, shots.length);
    assert.deepEqual(moment.shots.slice(0, 3).map(entry => entry.scene?.id), ['s-0', 's-1', 's-2']);
    assert.equal(moment.rendered, 2);
    assert.deepEqual(moment.loose.map(entry => entry.id), ['s-old']);
    assert.equal(moment.daySlot, undefined);
  });

  it('gives a Scene to one shot only, and reads a script with no shots planned', () => {
    const source = 'INT. KITCHEN - DAY\n\nShe waits.\n';
    const scene = parseScript(source).scenes[0]!;
    const made = createScene({ castId: 'mara', name: 'A', id: 'a', fromScript: { scriptId: 'k', sceneId: scene.id, shotId: 'x' }, now: 1 });
    const twice = [
      { id: 'x', sceneId: scene.id, purpose: 'action' as const, framing: 'full' as const, who: [], seconds: 3, madeSceneId: 'a' },
      { id: 'y', sceneId: scene.id, purpose: 'action' as const, framing: 'waist' as const, who: [], seconds: 3, madeSceneId: 'a' },
    ];
    const [moment] = shortMomentsOf({ id: 'k', source, shots: twice }, [made]);
    assert.deepEqual(moment!.shots.map(entry => entry.scene?.id), ['a', undefined]);
    const [unplanned] = shortMomentsOf({ id: 'k', source }, [made]);
    assert.deepEqual(unplanned!.shots, []);
    assert.deepEqual(unplanned!.loose.map(entry => entry.id), ['a']);
    assert.deepEqual(unplanned!.action, ['She waits.']);
  });

  it('says a card has more to show only for another voice, a second line or a second shot', () => {
    const short = dayAsShort({ day, castId: 'mara', leadName: 'Mara', now: 1000 })!;
    const [morning] = shortMomentsOf({ ...short.script, shots: short.shots }, short.scenes);
    // Today's moment: the lead's one line, one shot — the card already says it all.
    assert.equal(shortMomentHasMore(morning, ['MARA']), false);
    assert.equal(shortMomentHasMore(undefined, ['MARA']), false);
    assert.equal(shortMomentHasMore({ ...morning!, lines: [{ speaker: 'THEO', text: 'Hi.' }] }, ['MARA']), true);
    assert.equal(shortMomentHasMore({ ...morning!, lines: [...morning!.lines, { speaker: 'MARA', text: 'More.' }] }, ['MARA']), true);
    assert.equal(shortMomentHasMore({ ...morning!, shots: [...morning!.shots, ...morning!.shots] }, ['MARA']), true);
  });
});

describe('the board in its script’s order (Step 5f)', () => {
  it('takes the script’s scene order; a moment with no scene stays after the one it followed', () => {
    assert.deepEqual(
      shortSlotOrder(
        ['morning', 'afternoon', 'evening', 'night'],
        [{ daySlot: 'night' }, { daySlot: 'morning' }, {}, { daySlot: 'afternoon' }]
      ),
      // The evening (no scene) followed the afternoon on the board.
      ['night', 'morning', 'afternoon', 'evening']
    );
    // Nothing in the script: the board as it is.
    assert.deepEqual(shortSlotOrder(['morning', 'night'], []), ['morning', 'night']);
    // A scene of a moment the board doesn't have, and one named twice, are left out.
    assert.deepEqual(
      shortSlotOrder(['morning', 'night'], [{ daySlot: 'night' }, { daySlot: 'evening' }, { daySlot: 'night' }, { daySlot: 'morning' }]),
      ['night', 'morning']
    );
    // An empty first card stays first.
    assert.deepEqual(shortSlotOrder(['morning', 'afternoon', 'night'], [{ daySlot: 'night' }, { daySlot: 'afternoon' }]), ['morning', 'night', 'afternoon']);
  });
});
