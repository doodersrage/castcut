import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RoleplayStoryBeat } from '../story/roleplay';
import type { RoleplayToolCache } from '../play/settings';
import { addedEntryAdultMark } from '../gallery/picture-check';
import { filterOutDeletedGalleryEntries } from '../gallery/deleted-ids';
import { mergeGalleryWithServer } from '../gallery/server-sync';
import { normalizeSavedScene, resolveSceneChecks, type SavedScene } from './scenes';
import { storyAsScript } from './story-as-script';
import {
  normalizeStoryStills,
  settleStoryStills,
  STORY_STILL_KEEP_QUESTION,
  STORY_STILL_NOT_IN_GALLERY,
  STORY_STILL_REMOVED,
  STORY_STILLS_PER_SCENE,
  storyStillBadge,
  storyStillKeepMark,
  storyStillsCountLine,
  storyStillsFoldLine,
  storyStillSource,
  storyStillsOpenAtFirst,
  withStoryStillChecking,
  type StoryStillStatus,
} from './story-stills';

// Story stills with no Gallery entry (Story brief item 1, the owner's option 1, 2026-12-12):
// they stay Story stills beside their shot, folded, shown only to their owner, and each is kept
// only through Check and keep — a new entry held for the adult check, kept only on a pass.

const OLD = '11111111-2222-4333-8444-555555555555';
const NEW = '99999999-8888-4777-8666-555555555555';
const kept = (id = OLD) => `/api/gallery/media/${id}?variant=original`;
const comfy = (name: string) =>
  `/api/comfyui/view?comfyUrl=http%3A%2F%2F127.0.0.1%3A8188&filename=${name}.png&subfolder=&type=output`;

function scene(extra: Partial<SavedScene> = {}): SavedScene {
  return normalizeSavedScene({
    id: 'scene-s-1',
    castId: 'cast-a',
    name: 'Scene 1',
    takes: [],
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  })!;
}

describe('the stored list', () => {
  it('an old save with none reads exactly as before', () => {
    const raw = { id: 'scene-x', castId: 'cast-a', name: 'X', takes: [], createdAt: 1, updatedAt: 1 };
    const read = normalizeSavedScene(raw)!;
    assert.equal('storyStills' in read, false);
    assert.deepEqual(read, normalizeSavedScene({ ...raw, storyStills: 'not a list' }));
  });

  it('keeps each usable address once, never an inline picture, at most a few', () => {
    const list = normalizeStoryStills([
      { url: kept() },
      { url: kept() },
      { url: 'data:image/png;base64,AAAA' },
      { url: '' },
      ...Array.from({ length: 10 }, (_, index) => ({ url: comfy(`f${index}`) })),
    ])!;
    assert.equal(list.length, STORY_STILLS_PER_SCENE);
    assert.equal(list[0]!.url, kept());
    assert.equal(list.filter(still => still.url === kept()).length, 1);
  });

  it('a settled still never waits again', () => {
    const [still] = normalizeStoryStills([{ url: kept(), checkingId: 'x', outcome: 'withheld' }])!;
    assert.equal(still!.checkingId, undefined);
    assert.equal(still!.outcome, 'withheld');
  });

  it('the Scene keeps its Story stills through a save', () => {
    const read = scene({ storyStills: [{ url: kept(), promptId: 'p1' }] });
    assert.deepEqual(read.storyStills, [{ url: kept(), promptId: 'p1' }]);
  });
});

describe('where a still lives', () => {
  it('a kept copy, by its old entry id', () => {
    assert.deepEqual(storyStillSource(kept()), { kind: 'kept', entryId: OLD });
  });
  it('a ComfyUI file', () => {
    assert.deepEqual(storyStillSource(comfy('s1')), {
      kind: 'comfy',
      filename: 's1.png',
      subfolder: '',
      type: 'output',
      comfyUrl: 'http://127.0.0.1:8188',
    });
  });
  it('anything else: none', () => {
    assert.equal(storyStillSource('https://example.com/a.png'), null);
    assert.equal(storyStillSource('/api/gallery/media/not-an-id'), null);
    assert.equal(storyStillSource('/api/comfyui/view?filename=../x.png'), null);
  });
});

describe('the badges', () => {
  it('removed: "Removed from your Gallery", never "you deleted this"', () => {
    assert.equal(storyStillBadge('removed'), STORY_STILL_REMOVED);
    assert.equal(STORY_STILL_REMOVED, 'Removed from your Gallery');
    for (const text of [STORY_STILL_REMOVED, ...Object.values(STORY_STILL_KEEP_QUESTION)]) {
      assert.doesNotMatch(text, /you (deleted|removed)/i);
    }
  });
  it('a ComfyUI file with no entry: "Not in your Gallery"', () => {
    assert.equal(storyStillBadge('not-in-gallery'), STORY_STILL_NOT_IN_GALLERY);
    assert.equal(STORY_STILL_NOT_IN_GALLERY, 'Not in your Gallery');
  });
  it('in the Gallery, or not looked up yet: no badge', () => {
    assert.equal(storyStillBadge('in-gallery'), null);
    assert.equal(storyStillBadge(undefined), null);
  });
  it('Check and keep says it will be checked first', () => {
    assert.match(STORY_STILL_KEEP_QUESTION.removed, /removed from your Gallery.*checked first/);
    assert.match(STORY_STILL_KEEP_QUESTION['not-in-gallery'], /checked first/);
  });
});

describe('the lines', () => {
  const statuses: Record<string, StoryStillStatus> = {
    [kept()]: 'removed',
    [kept(NEW)]: 'removed',
    [comfy('a')]: 'not-in-gallery',
    [comfy('b')]: 'missing',
  };
  const statusOf = (url: string) => statuses[url];

  it('a shot folds under "2 removed from your Gallery"', () => {
    assert.equal(
      storyStillsFoldLine([{ url: kept() }, { url: kept(NEW) }], statusOf),
      '2 removed from your Gallery'
    );
    assert.equal(
      storyStillsFoldLine([{ url: kept() }, { url: comfy('a') }, { url: comfy('b') }], statusOf),
      '1 removed from your Gallery · 1 not in your Gallery · 1 picture missing'
    );
  });

  it('the count above the shots', () => {
    assert.equal(
      storyStillsCountLine(
        [{ storyStills: [{ url: kept() }, { url: kept(NEW) }] }, { storyStills: [{ url: comfy('a') }] }, {}],
        statusOf
      ),
      "2 Story stills here were removed from your Gallery; 1 isn't in it."
    );
    assert.equal(
      storyStillsCountLine([{ storyStills: [{ url: comfy('a') }] }], statusOf),
      "1 Story still here isn't in your Gallery."
    );
    assert.equal(storyStillsCountLine([{}], statusOf), '');
  });

  it('folded, except on a shot with no still of its own', () => {
    assert.equal(storyStillsOpenAtFirst({ takes: [] }), true);
    assert.equal(storyStillsOpenAtFirst({ takes: [{}] }), false);
  });
});

describe('Check and keep: a new entry held for the check', () => {
  it('its mark is pending for the full check, whatever the rating — never passed', () => {
    const mark = storyStillKeepMark(5);
    assert.equal(mark.state, 'pending');
    assert.equal(mark.sweep, true);
    // Added as a new take (not restored): the mark it's added with stays pending.
    const added = addedEntryAdultMark({ adultCheck: mark, status: 'completed' }, []);
    assert.equal(added?.state, 'pending');
  });

  it('a new entry is not hidden by the old id on the deletion list', () => {
    const entry = { id: NEW, promptId: `story-still-${NEW}`, queuedAt: 1 };
    assert.deepEqual(filterOutDeletedGalleryEntries([entry], [OLD]), [entry]);
    const { merged } = mergeGalleryWithServer([entry], [] as Array<typeof entry>, [OLD]);
    assert.ok(merged.some(item => item.id === NEW));
  });

  it('asked: the still waits on the new entry', () => {
    const stills = withStoryStillChecking([{ url: kept() }, { url: comfy('a') }], kept(), 'n1');
    assert.deepEqual(stills, [{ url: kept(), checkingId: 'n1' }, { url: comfy('a') }]);
  });
});

describe('kept only when the check passes', () => {
  const waiting = () => scene({ storyStills: [{ url: kept(), checkingId: 'n1' }] });
  const entry = (state?: string, status = 'completed') => ({
    promptId: 'n1',
    status,
    imageUrl: kept(NEW),
    ...(state ? { adultCheck: { state } } : {}),
  });

  it('still being checked: no take, still waiting', () => {
    for (const state of ['pending', 'unchecked']) {
      const settled = settleStoryStills(waiting(), [entry(state)], 9);
      assert.equal(settled.takes.length, 0);
      assert.equal(settled.keptTakeId, undefined);
      assert.equal(settled.storyStills?.[0]?.checkingId, 'n1');
    }
  });

  it('its entry not in this gallery yet: waits', () => {
    const before = waiting();
    assert.equal(settleStoryStills(before, [], 9), before);
    const settled = settleStoryStills(waiting(), [], 9);
    assert.equal(settled.takes.length, 0);
    assert.equal(settled.storyStills?.[0]?.checkingId, 'n1');
  });

  it('passed: a take, and the kept take of a shot with none', () => {
    const settled = settleStoryStills(waiting(), [entry('passed')], 9);
    assert.deepEqual(settled.takes.map(take => take.id), ['n1']);
    assert.equal(settled.keptTakeId, 'n1');
    assert.deepEqual(settled.keptBy, { takeId: 'n1', by: 'hand' });
    assert.equal(settled.storyStills, undefined);
    // A clean picture check takes the mark off: no mark is a pass too.
    assert.equal(settleStoryStills(waiting(), [entry()], 9).keptTakeId, 'n1');
  });

  it('passed on a shot that already has a kept take: added, the kept take stays', () => {
    const before = scene({
      takes: [{ id: 't0', promptId: 't0', imageUrl: comfy('t0'), at: 1 }],
      keptTakeId: 't0',
      keptBy: { takeId: 't0', by: 'hand' },
      storyStills: [{ url: kept(), checkingId: 'n1' }],
    });
    const settled = settleStoryStills(before, [entry('passed')], 9);
    assert.equal(settled.keptTakeId, 't0');
    assert.deepEqual(settled.takes.map(take => take.id), ['t0', 'n1']);
  });

  it('withheld: never a take, said on the still', () => {
    const settled = settleStoryStills(waiting(), [entry('withheld')], 9);
    assert.equal(settled.takes.length, 0);
    assert.equal(settled.keptTakeId, undefined);
    assert.deepEqual(settled.storyStills, [{ url: kept(), outcome: 'withheld' }]);
  });

  it('failed: never a take, the picture missing', () => {
    const settled = settleStoryStills(waiting(), [entry(undefined, 'error')], 9);
    assert.equal(settled.takes.length, 0);
    assert.deepEqual(settled.storyStills, [{ url: kept(), outcome: 'missing' }]);
  });

  it('through the Shot page\'s check pass, with the revision raised', () => {
    const before = waiting();
    const settled = resolveSceneChecks(before, [entry('passed')], 9);
    assert.equal(settled.keptTakeId, 'n1');
    assert.ok((settled.rev ?? 0) > (before.rev ?? 0));
    // And a pending one leaves the shot as it was.
    assert.equal(resolveSceneChecks(before, [entry('pending')], 9), before);
  });
});

describe('Take this to Script leaves stills with no Gallery entry beside their shot', () => {
  const pic = (name: string) => `/api/comfyui/view?filename=${name}.png`;
  const beat = (n: number): RoleplayStoryBeat =>
    ({
      id: `b${n}`,
      at: n,
      title: `Scene ${n}`,
      blurb: `She waits at a café table. Scene ${n}.`,
      castId: 'cast-a',
      promptId: `p${n}`,
      imageUrl: pic(`s${n}`),
      stillStatus: 'completed',
    }) as RoleplayStoryBeat;

  it('not in the Gallery: a Story still; clear: a take; withheld or held: neither', () => {
    const out = storyAsScript({
      story: { story: [beat(1), beat(2), beat(3), beat(4)] } as RoleplayToolCache,
      castId: 'cast-a',
      leadName: 'Lead',
      title: 'T',
      gallery: [
        { promptId: 'p1', status: 'completed', imageUrl: pic('s1') },
        { promptId: 'p3', status: 'completed', imageUrl: pic('s3'), adultCheck: { state: 'pending', at: 1 } },
        { promptId: 'p4', status: 'completed', imageUrl: pic('s4'), adultCheck: { state: 'withheld', at: 1 } },
      ],
      adultEnabled: false,
      now: 10,
      id: 'script-s',
    });
    assert.ok('script' in out);
    const [one, two, three, four] = out.scenes;
    assert.equal(one!.storyStills, undefined);
    assert.equal(one!.keptTakeId, 'p1');
    assert.deepEqual(two!.storyStills, [{ url: pic('s2'), promptId: 'p2' }]);
    assert.equal(two!.takes.length, 0);
    assert.equal(three!.storyStills, undefined);
    assert.equal(four!.storyStills, undefined);
    // Read back the same.
    assert.deepEqual(normalizeSavedScene(two)!.storyStills, two!.storyStills);
  });
});
