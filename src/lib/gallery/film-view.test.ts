import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import type { FilmTreeShot } from './film-tree';
import {
  castFilms,
  claimedKeys,
  filmEntryLookup,
  filmIsHeld,
  looseEntries,
  shotViewOf,
  shotVisible,
  takeViewOf,
} from './film-view';

const entry = (id: string, extra: Partial<ComfyGalleryEntry> = {}): ComfyGalleryEntry =>
  ({
    id,
    promptId: `p-${id}`,
    prompt: '',
    comfyUrl: '',
    status: 'completed',
    queuedAt: 1,
    images: [],
    characterId: 'c1',
    ...extra,
  }) as ComfyGalleryEntry;

const shot: FilmTreeShot = {
  id: 's1',
  name: 'Shot 1',
  castId: 'c1',
  keptTakeId: 't1',
  createdAt: 1,
  takes: [
    { id: 't1', at: 1, stars: 2 },
    { id: 't2', at: 3, stars: 5, clipPromptId: 'clip2' },
    { id: 't3', at: 2 },
  ],
};
const none = new Set<string>();

describe('takeViewOf', () => {
  it('finds the picture and clip by entry; says missing; holds', () => {
    const lookup = filmEntryLookup([entry('t1'), entry('t2'), entry('clip2')], none);
    assert.equal(takeViewOf(shot.takes[0], 't1', lookup).state, 'entry');
    assert.equal(takeViewOf(shot.takes[1], 't1', lookup).clip.state, 'entry');
    assert.equal(takeViewOf(shot.takes[2], 't1', lookup).state, 'missing');
    const held = filmEntryLookup([entry('t2'), entry('clip2')], new Set(['p-t2']));
    const view = takeViewOf(shot.takes[1], 't1', held);
    assert.equal(view.state, 'held');
    assert.equal(view.entry, undefined);
    assert.equal(view.clip.state, 'held');
  });

  it('a clip with only a URL stays held until its address is cleared, and when it cannot be asked', () => {
    const take = { id: 'tu', at: 1, clipUrl: '/c.mp4' };
    const lookup = filmEntryLookup([entry('tu')], none);
    assert.equal(takeViewOf(take, undefined, lookup).clip.state, 'held');
    assert.equal(takeViewOf(take, undefined, lookup, new Set()).clip.state, 'held');
    assert.deepEqual(takeViewOf(take, undefined, lookup, new Set(['/c.mp4'])).clip, {
      state: 'url',
      url: '/c.mp4',
    });
  });

  it('a clip URL on a take whose source is held stays held even when cleared', () => {
    const take = { id: 'tu', at: 1, clipUrl: '/c.mp4' };
    const lookup = filmEntryLookup([entry('tu')], new Set(['tu']));
    assert.equal(takeViewOf(take, undefined, lookup, new Set(['/c.mp4'])).clip.state, 'held');
  });
});

describe('shotViewOf', () => {
  const lookup = filmEntryLookup([entry('t1'), entry('t2'), entry('t3'), entry('clip2')], none);

  it('puts the kept take first and the others newest first', () => {
    const view = shotViewOf(shot, lookup, {});
    assert.equal(view.kept?.take.id, 't1');
    assert.deepEqual(
      view.others.map(v => v.take.id),
      ['t2', 't3']
    );
    assert.equal(view.shown, 3);
  });

  it('a filter shows passing takes, counts them, and says when the kept take is hidden', () => {
    const view = shotViewOf(shot, lookup, { minStars: 4 });
    assert.deepEqual(
      view.others.map(v => v.take.id),
      ['t2']
    );
    assert.equal(view.kept, null);
    assert.equal(view.keptHiddenByFilter, true);
    assert.equal(view.shown, 1);
    assert.equal(view.total, 3);
    assert.equal(shotVisible(view, { minStars: 4 }), true);
    const empty = shotViewOf({ ...shot, keptTakeId: undefined }, lookup, { minStars: 4, hasClip: false, keptOnly: true });
    assert.equal(shotVisible(empty, { keptOnly: true }), false);
  });

  it('with a filter, held and missing takes are not shown but counted', () => {
    const view = shotViewOf(shot, filmEntryLookup([entry('t1'), entry('t2')], new Set(['p-t2'])), { hasClip: true });
    assert.equal(view.notJudged, 2);
  });

  it('with no filter, held and missing takes still show as tiles', () => {
    const view = shotViewOf(shot, filmEntryLookup([entry('t1'), entry('t2')], new Set(['p-t2'])), {});
    assert.equal(view.shown, 3);
    assert.deepEqual(
      view.others.map(v => v.state),
      ['held', 'missing']
    );
  });
});

describe('the Gallery filters (desk)', () => {
  const lookup = filmEntryLookup([entry('t1'), entry('t2'), entry('t3')], none);
  it('a take whose entry the Gallery filters leave out is hidden, not "missing"', () => {
    const view = shotViewOf(shot, lookup, {}, undefined, new Set(['t2']));
    assert.deepEqual(
      view.others.map(v => v.take.id),
      ['t2']
    );
    assert.equal(view.filtered, true);
    assert.equal(view.keptHiddenByFilter, true);
    assert.equal(view.shown, 1);
  });
  it('with no Gallery filter on, nothing is judged', () => {
    const view = shotViewOf(shot, lookup, {});
    assert.equal(view.filtered, false);
    assert.equal(view.shown, 3);
  });
});

describe('films and loose files', () => {
  const film = (id: string, shots: object[], extra: Partial<ComfyGalleryEntry> = {}) =>
    entry(id, {
      derivedKind: 'film',
      cutRecipe: { version: 1, shots } as ComfyGalleryEntry['cutRecipe'],
      ...extra,
    });

  it('a film is held when any of its shots is, or it is', () => {
    const f = film('f1', [{ entryId: 'a' }, { entryId: 'b' }]);
    assert.equal(filmIsHeld(f, new Set(['b'])), true);
    assert.equal(filmIsHeld(f, new Set(['p-f1'])), true);
    assert.equal(filmIsHeld(f, none), false);
  });

  it('lists a Cast\'s finished films only', () => {
    const list = castFilms(
      [film('f1', []), entry('x'), film('f2', [], { characterId: 'other' })],
      'c1'
    );
    assert.deepEqual(
      list.map(e => e.id),
      ['f1']
    );
  });

  it('loose files are what no Shot claims; versions of a claimed take count on it', () => {
    const claimed = claimedKeys([shot, { ...shot, id: 's2', takes: [{ id: 'z', at: 1 }] }]);
    const { loose, versionsOf } = looseEntries(
      [
        entry('t1'),
        entry('free'),
        entry('up', { parentGalleryEntryId: 't1', derivedKind: 'upscale' }),
        entry('film', { derivedKind: 'film', cutRecipe: { version: 1, shots: [] } as never }),
        entry('other', { characterId: 'x' }),
        entry('err', { status: 'error' }),
      ],
      'c1',
      claimed
    );
    assert.deepEqual(
      loose.map(e => e.id),
      ['free']
    );
    assert.equal(versionsOf.get('t1'), 1);
  });
});
