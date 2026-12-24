import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DaySlotStill } from '../day/planner';
import type { SavedScene } from '../day/scenes';
import type { CutShotEdit } from './cut-plan';
import { cutShortCheck, episodeWay, openShortPicturesNote, otherShortQuestion, withOpenShortPictures, type OtherShort, type ShortRecord } from './cut-other-short';

const MOMENTS = ['morning', 'noon', 'evening', 'night'] as const;
const title = (moment: string) => moment[0]!.toUpperCase() + moment.slice(1);
type Still = Partial<DaySlotStill>;
/** A Short named by a letter: its words and its pictures, take `take`. */
const still = (name: string, moment: string, take = 1, more: Still = {}): DaySlotStill => ({
  slotId: moment, status: 'completed', imageUrl: `/${name}-${moment}-${take}.png`, promptId: `${name}-${moment}-${take}`, ...more,
}) as DaySlotStill;
const slot = (name: string, moment: string) => ({ id: moment, label: title(moment), sceneHints: `${name} at ${moment}`, line: `${name} says ${moment}` });
const short = (name: string, take = 1, more: (moment: string) => Still = () => ({}), moments: readonly string[] = MOMENTS): ShortRecord => ({
  slots: moments.map(moment => slot(name, moment)) as never,
  stills: moments.map(moment => still(name, moment, take, more(moment))),
});
const named = (name: string, record: ShortRecord): OtherShort => ({ ...record, name });

/** The pins Cut writes of a Short's shots as they are now. */
const cutFrom = (record: ShortRecord): Record<string, CutShotEdit> =>
  Object.fromEntries(
    record.stills!.map(one => {
      const clip = one.clipStatus === 'completed';
      return [
        `day:${one.slotId}`,
        {
          pin: {
            url: clip ? one.clipUrl! : one.imageUrl!,
            kind: clip ? 'clip' : 'still',
            entryId: (clip ? one.clipPromptId : one.promptId) || (clip ? `${one.slotId}-clip` : one.slotId),
            ...(clip ? { thumbUrl: one.imageUrl } : {}),
            title: title(one.slotId),
            at: 1,
          },
        },
      ];
    })
  );
type Input = Parameters<typeof cutShortCheck>[0];
const check = (edits: Record<string, CutShotEdit>, open: Input['open'], more: Partial<Input> = {}) => {
  const here = new Set(open.stills!.map(one => `day:${one.slotId}`));
  const { notOpen: _notOpen, cantPlay: _cantPlay, ...said } = cutShortCheck({
    edits,
    playing: key => (here.has(key.replace(/[#~].*$/, '')) ? edits[key]!.pin : null),
    open,
    others: [],
    scenes: [],
    shortPicked: true,
    plays: here.size > 0,
    ...more,
  });
  return said;
};
/** What Cut says, without the parts of the question. */
const said = (...input: Parameters<typeof check>) => {
  const { pictures: _pictures, ...lines } = check(...input);
  return lines;
};
/** Deliberately loose: any pinned picture that isn't the one the board plays now is another Short's. */
const looseRule = (edits: Record<string, CutShotEdit>, open: ShortRecord) =>
  Object.values(edits).some(({ pin }) => !open.stills!.some(one => pin!.url === (one.clipUrl ?? one.imageUrl)));

/** The Scenes of a linked Short, each with these takes. */
const scenesOf = (name: string, takes: readonly number[], script = `script-${name}`): SavedScene[] =>
  MOMENTS.map(moment => ({
    id: `${name}-${moment}`, castId: 'ada', name: moment, slot: slot(name, moment), fromDaySlot: moment, fromScript: { scriptId: script, sceneId: moment },
    takes: takes.map(take => ({ id: `${name}-${moment}-${take}`, imageUrl: `/${name}-${moment}-${take}.png`, at: take })),
  })) as never;
const link = (name: string) => ({ shortLink: { scriptId: `script-${name}` } });
const clipOf = (name: string, moment: string, take: number): Still => ({ clipStatus: 'completed', clipUrl: `/${name}-${moment}-clip${take}.mp4`, clipPromptId: `clip-${name}-${moment}-${take}` });

const A = short('A');
const B = short('B');
const pinsOfA = cutFrom(A);

describe('the same Short, changed since the cut: nothing is said', () => {
  const redone = short('A', 2, moment => ({ previousTake: { imageUrl: `/A-${moment}-1.png` } }));
  const clips = short('A', 1, moment => clipOf('A', moment, 1));
  const longer = short('A', 1, moment => ({ ...clipOf('A', moment, 2), clipRenderPromptId: `clip-A-${moment}-1` }));
  const reworded: ShortRecord = { ...short('A', 3), slots: A.slots!.map(one => ({ ...one, line: 'New words', sceneHints: 'New' })) as never };
  const cases: Array<[string, Record<string, CutShotEdit>, ShortRecord, Partial<Input>?]> = [
    ['new stills', pinsOfA, redone],
    ['one new still, twice', pinsOfA, { ...A, stills: [still('A', 'morning', 3), ...A.stills!.slice(1)] }],
    ['two takes to pick from', cutFrom(short('A', 2)), short('A', 1, moment => ({ twoTakes: { promptId: `A-${moment}-2`, imageUrl: `/A-${moment}-2.png` } }))],
    ['an area fixed, twice', pinsOfA, short('A', 3, moment => ({ fixHistory: [{ imageUrl: `/A-${moment}-1.png` }], previousTake: { imageUrl: `/A-${moment}-2.png`, kind: 'fix-area' } }))],
    ['clips made from its stills', pinsOfA, clips],
    ['clips made longer', cutFrom(clips), longer],
    ['clips made anew', cutFrom(clips), short('A', 1, moment => clipOf('A', moment, 5))],
    ['its pictures moved to the Gallery', pinsOfA, short('A', 1, moment => ({ imageUrl: `/api/gallery/media/${moment}` }))],
    ['a linked Short with new stills, twice', pinsOfA, { ...short('A', 3), ...link('A') }, { scenes: scenesOf('A', [1, 2, 3]) }],
    ['a linked Short after its script and its stills changed', pinsOfA, { ...reworded, ...link('A') }, { scenes: scenesOf('A', [1, 3]) }],
    ['a linked Short whose takes were deleted', pinsOfA, { ...short('A', 3), ...link('A') }, { scenes: scenesOf('A', [3]).map(scene => ({ ...scene, removedTakeIds: [`A-${scene.fromDaySlot}-1`] })) }],
    ['new stills twice, with an episode of the same words', pinsOfA, short('A', 3), { others: [named('Season 1, episode 1', A)] }],
    [
      'new stills twice and one line changed, with an episode from before',
      pinsOfA,
      { ...short('A', 3), slots: A.slots!.map((one, index) => (index ? one : { ...one, line: 'Another line' })) as never },
      { others: [named('Season 1, episode 1', A)] },
    ],
    [
      'one new still and every line changed, with an episode from before',
      pinsOfA,
      { ...reworded, stills: [still('A', 'morning', 3), ...A.stills!.slice(1)] },
      { others: [named('Season 1, episode 1', A)] },
    ],
  ];
  for (const [name, edits, open, more] of cases)
    it(name, () => {
      assert.deepEqual(said(edits, open, more), {});
      assert.equal(otherShortQuestion(check(edits, open, more), 'film'), null);
      assert.ok(looseRule(edits, open), 'a loose rule says something here');
    });

  it('close-ups added, and made anew', () => {
    const angles = (take: number) => (moment: string): Still => ({ angles: [{ kind: 'face', imageUrl: `/A-${moment}-face${take}.png`, for: `/A-${moment}-1.png` }] });
    const face = { pin: { url: '/A-morning-face1.png', kind: 'still' as const, entryId: 'morning-face', title: 'Morning · close-up', at: 1 } };
    assert.deepEqual(said(pinsOfA, short('A', 1, angles(1))), {});
    assert.deepEqual(said({ ...pinsOfA, 'day:morning#face': face }, short('A', 1, angles(2))), {});
  });

  it('a moment removed: the shot is named, and nothing is asked', () => {
    const open = short('A', 1, undefined, MOMENTS.slice(0, 3));
    const found = check(pinsOfA, open);
    assert.deepEqual(found, { missing: '1 shot of this cut can’t play with the Short that is open, and won’t be in the film: Night.' });
    assert.equal(otherShortQuestion(found, 'film'), null);
  });

  it('a cut with no pinned shot, with every one left out, or of other sources', () => {
    assert.deepEqual(said({}, B), {});
    assert.deepEqual(said(Object.fromEntries(Object.entries(pinsOfA).map(([key, edit]) => [key, { ...edit, include: false }])), B), {});
    assert.deepEqual(said({ 'scenes:x': pinsOfA['day:morning']!, 'story:x@1': pinsOfA['day:noon']!, 'x:1': {} }, B), {});
  });
});

describe('another Short is open', () => {
  const another = (name: string) => `Some pictures in this cut are from another Short, ${name}. The words and voices are from the Short that is open now.`;
  const cantTell =
    'None of this cut’s Short pictures are in the Short that is open now. They may be from another Short, or from before you made new ones. The words and voices are from the open Short.';

  it('one with a record is named: an episode, one kept aside, another Cast’s', () => {
    for (const name of ['Ada · Season 1, episode 2', 'the Short kept aside', 'Bo’s Short'])
      assert.deepEqual(said(pinsOfA, B, { others: [named('Season 1, episode 1', short('C')), named(name, A)] }), { otherWords: another(name) });
  });

  it('moments nobody filled in don’t make two Shorts the same', () => {
    const blank = ['evening', 'night'].map(id => ({ id, label: title(id) }));
    const padded = (name: string): ShortRecord => ({
      slots: [slot(name, 'morning'), { id: 'noon', label: 'Noon' }, ...blank] as never,
      stills: [still(name, 'morning')],
    });
    assert.equal(check(cutFrom(padded('A')), padded('B'), { others: [named('X', padded('A'))] }).otherWords, another('X'));
  });

  it('linked, and the cut edited since: its shots go by their Scenes’ keys', () => {
    const open = { ...B, ...link('B') };
    const scenes = scenesOf('B', [1]);
    const byScene = (edits: Record<string, CutShotEdit>) =>
      Object.fromEntries(Object.entries(edits).map(([key, edit]) => [key.replace('day:', 'scenes:B-'), edit]));
    const more = (edits: Record<string, CutShotEdit>, others: OtherShort[] = []) => ({ scenes, others, playing: (key: string) => edits[key]!.pin });
    const ofA = byScene(pinsOfA);
    assert.equal(check(ofA, open, more(ofA, [named('X', A)])).otherWords, another('X'));
    assert.equal(check(ofA, open, more(ofA)).otherWords, cantTell);
    // Its script isn't in the cut: said only when nothing plays and they aren't its own pictures.
    const none = { playing: () => null };
    assert.deepEqual(said(ofA, open, { ...more(ofA), ...none }), {});
    assert.match(check(ofA, open, { ...more(ofA), ...none, plays: false }).nothingPlays!, /^None of this cut’s shots/);
    assert.deepEqual(said(byScene(cutFrom(B)), open, { ...more(ofA), ...none, plays: false }), {});
    // Those Scenes are another Short's than the one open now, linked or not; where they play they aren't its.
    for (const third of [short('C', 3), { ...short('C', 3), ...link('C') }]) {
      assert.match(check(ofA, third, { ...more(ofA), ...none, plays: false }).nothingPlays!, /^None of this cut’s shots/);
      assert.deepEqual(said(ofA, third, more(ofA)), {});
    }
    const ofB = byScene(cutFrom(B));
    assert.deepEqual(said(ofB, { ...short('B', 3), ...link('B') }, { ...more(ofB), scenes: scenesOf('B', [1, 3]) }), {});
  });

  it('one shot of it is enough', () => {
    const edits = { ...cutFrom(B), 'day:night': pinsOfA['day:night']! };
    assert.equal(check(edits, B, { others: [named('X', A)] }).otherWords, another('X'));
  });

  it('linked: its record is known by its Shots’ takes too', () => {
    const scenes = [...scenesOf('A', [1, 2]), ...scenesOf('B', [1])];
    const aside = named('the Short kept aside', { ...short('A', 2), ...link('A') });
    assert.equal(check(pinsOfA, { ...B, ...link('B') }, { scenes, others: [aside] }).otherWords, another('the Short kept aside'));
  });

  it('without a record it can’t be told, and that is what it says', () => {
    assert.deepEqual(said(pinsOfA, B), { otherWords: cantTell });
    assert.deepEqual(said(pinsOfA, short('A', 3)), { otherWords: cantTell });
    assert.deepEqual(said(pinsOfA, { ...B, ...link('B') }, { scenes: scenesOf('B', [1]) }), { otherWords: cantTell });
  });

  it('ids that only stand in for one never match', () => {
    const bare = (name: string) => short(name, 1, () => ({ promptId: undefined }));
    const clips = (name: string) => short(name, 1, moment => ({ ...clipOf(name, moment, 1), clipPromptId: undefined, promptId: undefined }));
    assert.equal(check(cutFrom(bare('A')), bare('B')).otherWords, cantTell);
    // A Short may even keep such an id as its own.
    const kept = { ...clips('B'), stills: clips('B').stills!.map(one => ({ ...one, promptId: `${one.slotId}-clip`, clipPromptId: one.slotId })) };
    assert.equal(check(cutFrom(clips('A')), kept).otherWords, cantTell);
  });

  it('with fewer moments: the shots that can’t play are counted and named, left-out ones not', () => {
    const open = short('B', 1, undefined, MOMENTS.slice(0, 2));
    assert.equal(check(pinsOfA, open).missing, '2 shots of this cut can’t play with the Short that is open, and won’t be in the film: Evening and Night.');
    const edits = { ...pinsOfA, 'day:evening': { ...pinsOfA['day:evening']!, include: false } };
    assert.match(check(edits, open).missing!, /^1 shot .*: Night\.$/);
    assert.equal(check(pinsOfA, open, { shortPicked: false }).missing, undefined);
  });

  it('nothing can play: only that is said', () => {
    const found = check(pinsOfA, { slots: [], stills: [] });
    assert.deepEqual(found, { nothingPlays: 'None of this cut’s shots can play with the Short that is open. Open the Short it was made from.' });
    assert.equal(otherShortQuestion(found, 'film'), null);
  });

  it('the question, for a film, an episode and an editor', () => {
    const found = check(pinsOfA, short('B', 1, undefined, MOMENTS.slice(0, 3)));
    const film = otherShortQuestion(found, 'film')!;
    assert.deepEqual([film.title, film.confirmLabel, film.cancelLabel], ['Make the film with these pictures?', 'Make it with these', 'Don’t make it']);
    const none = 'None of this cut’s Short pictures are in the Short that is open now. They may be from another Short, or from before you made new ones.';
    const words = 'The words and voices would be the open Short’s.';
    assert.equal(film.body, `${none} The film would show the cut’s own, not the ones of the Short that is open. ${words}\n\n${found.missing}`);
    assert.equal(otherShortQuestion(found, 'episode')!.body, `${film.body}\n\nSeasons will list it as an episode of the open Short.`);
    const queue = otherShortQuestion(found, 'queue')!;
    assert.deepEqual([queue.title, queue.confirmLabel, queue.cancelLabel, queue.body], ['Queue the film with these pictures?', 'Queue it with these', 'Don’t queue it', film.body]);
    const editor = otherShortQuestion(found, 'editor')!;
    assert.deepEqual([editor.title, editor.confirmLabel, editor.cancelLabel], ['Export with these pictures?', 'Export with these', 'Don’t export']);
    assert.match(editor.body, /The export would show the cut’s own/);
  });

  it('the question names both Casts where they are known', () => {
    const others = [{ ...named('Ada’s Short', A), castId: 'cast-ada' }];
    const body = (cast?: string) => otherShortQuestion(check(pinsOfA, { ...B, castId: 'cast-bo', ...(cast ? { cast } : {}) }, { others }), 'film')!.body;
    const some = 'Some pictures in this cut are from another Short, Ada’s Short. The film would show those, not the ones of';
    const words = 'The words and voices would be the open Short’s.';
    assert.equal(body('Bo'), `${some} Bo’s Short, which is open. ${words}`);
    assert.equal(body(), `${some} the Short that is open. ${words}`);
  });
});

describe('the ways out', () => {
  const name = 'Season 1, episode 1';
  const day = (more: object = {}) => ({ ...B, ...more }) as never;
  const snapshot = A as never;
  const way = (more: object = {}, activeCastId = 'ada') => episodeWay({ day: day(more), castId: 'ada', activeCastId, snapshot, name });
  const aside = { ...short('C'), castId: 'ada', reason: 'A reason', at: 1 };
  const link = { label: 'Show it on the Cast page', href: '/characters/ada?tab=film' };
  const drops = { why: `Opening ${name} now would drop the Short that is kept aside.` };

  it('an episode is shown on the Cast page unless opening it would lose a Short', () => {
    assert.deepEqual(way(), link);
    assert.deepEqual(way({ setAsideDay: aside }), drops);
    // Only a plan: words, or a link, and no stills. An empty board has nothing to lose.
    const plan = { why: `Opening ${name} now would replace the open Short, and it wouldn’t be kept.` };
    assert.deepEqual(way({ stills: [] }), plan);
    assert.deepEqual(way({ slots: [], stills: [], shortLink: { scriptId: 's' } }), plan);
    assert.deepEqual(way({ slots: [{ id: 'morning', label: 'Morning' }], stills: [] }), link);
  });

  it('…also another Cast’s, which is put away for them', () => {
    assert.deepEqual(way({ setAsideDay: aside }, 'bo'), link);
    assert.deepEqual(way({ setAsideDay: aside, parkedDays: { ada: { ...short('D'), at: 1 } } }, 'bo'), drops);
    assert.equal(way({ parkedDays: { ada: { ...short('D'), stills: [], at: 1 } } }, 'bo'), undefined);
  });

  it('a trim stays only where it fits; a shot that can’t play keeps its other edits, without its pin', () => {
    const pin = (n: number) => ({ url: `/A-${n}.mp4`, kind: 'clip' as const, at: 1 });
    const offered = (key: string) => ({ key, title: key, url: `/B-${key}.mp4`, kind: 'clip' as const });
    const edits = { shots: { a: { trimStartSec: 1, trimEndSec: 3, pin: pin(1) }, b: { trimStartSec: 4, pin: pin(2) }, c: { holdSec: 2, pin: pin(3) }, d: { pin: pin(4) } } };
    const before = JSON.stringify(edits);
    const { shots } = withOpenShortPictures(edits, [{ key: 'a', offered: offered('a'), offeredDurationSec: 5 }, { key: 'b', offered: offered('b'), offeredDurationSec: 3 }], ['c', 'd'])!;
    assert.deepEqual([shots!.a!.trimStartSec, shots!.a!.trimEndSec, shots!.a!.pin!.url, shots!.a!.pin!.previous!.url], [1, 3, '/B-a.mp4', '/A-1.mp4']);
    assert.deepEqual([shots!.b!.trimStartSec, shots!.b!.pin!.previous!.trimStartSec], [undefined, 4]);
    assert.deepEqual([shots!.c, 'd' in shots!], [{ holdSec: 2 }, false]);
    assert.equal(JSON.stringify(edits), before);
  });

  it('says how many', () => {
    assert.equal(openShortPicturesNote(3), '3 shots use the open Short’s pictures now. Ctrl+Z puts them back.');
    assert.equal(openShortPicturesNote(1), '1 shot uses the open Short’s pictures now. Ctrl+Z puts it back.');
  });
});
