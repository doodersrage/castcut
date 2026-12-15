import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sceneTakeMarks, scenesWithTakeChange, scenesWithTakeStars } from './gallery-take-marks';
import {
  createScene,
  sceneFromServerRun,
  sceneRevOf,
  sceneRunBaseOf,
  serverScenePatch,
  setSceneTakeNotes,
  setSceneTakeReview,
  type SavedScene,
  type SceneTake,
} from './scenes';

/**
 * Gallery item 5, PR 1 (2026-12-10): a Scene take's stars, Keep and Approve, as the Gallery reads
 * them, and a Gallery rating written to the take through the Scene's own paths.
 */
const take = (id: string, at: number, extra: Partial<SceneTake> = {}): SceneTake => ({
  id,
  promptId: id,
  imageUrl: `/${id}.png`,
  at,
  ...extra,
});
const start: SavedScene = {
  ...createScene({
    castId: 'mara',
    id: 's1',
    name: 'Kitchen',
    slot: { id: 'morning', label: 'Morning', location: 'kitchen', line: 'Coffee first.' } as never,
    now: 1000,
  }),
  takes: [
    take('t1', 1100, { stars: 4 }),
    take('t2', 1200, { clipPromptId: 'clip-t2', review: 'approved' }),
    take('t3', 1300, { stars: 3, note: 'hands wrong' }),
  ],
  keptTakeId: 't3',
  rev: 2,
};
const other: SavedScene = {
  ...createScene({ castId: 'jo', id: 's2', name: 'Porch', now: 1000 }),
  takes: [take('u1', 1400, { stars: 2 })],
  rev: 1,
};
const takeOf = (scenes: readonly SavedScene[], sceneId: string, takeId: string) =>
  scenes.find(scene => scene.id === sceneId)?.takes.find(entry => entry.id === takeId);

describe('Scene takes as the Gallery reads them (sceneTakeMarks)', () => {
  it('stars, kept, approved and the note, by the take id, its prompt id and its clip’s prompt id', () => {
    const marks = sceneTakeMarks([start, other]);
    assert.deepEqual(marks.get('t1'), { stars: 4 });
    assert.deepEqual(marks.get('t2'), { review: 'approved' });
    assert.deepEqual(marks.get('clip-t2'), { review: 'approved' });
    assert.deepEqual(marks.get('t3'), { stars: 3, kept: true, note: 'hands wrong' });
    assert.deepEqual(marks.get('u1'), { stars: 2 });
    assert.equal(marks.has('nope'), false);
  });
});

describe('a Gallery rating written to the take (scenesWithTakeStars)', () => {
  it('sets only the stars: the note, review and kept take stay; the revision goes up', () => {
    const { scenes, written } = scenesWithTakeStars([start, other], new Set(['t3']), 5, 5000);
    assert.equal(written, 1);
    const rated = takeOf(scenes, 's1', 't3')!;
    assert.equal(rated.stars, 5);
    assert.equal(rated.note, 'hands wrong');
    const scene = scenes.find(entry => entry.id === 's1')!;
    assert.equal(scene.keptTakeId, 't3');
    assert.equal(sceneRevOf(scene), 3);
    assert.equal(scene.updatedAt, 5000);
    // The other Scene is the same object.
    assert.equal(scenes[1], other);
  });

  it('finds the take by its clip’s prompt id, across Casts, and null clears', () => {
    const byClip = scenesWithTakeStars([start, other], new Set(['clip-t2']), 4, 5000);
    assert.equal(byClip.written, 1);
    assert.equal(takeOf(byClip.scenes, 's1', 't2')?.stars, 4);
    assert.equal(takeOf(byClip.scenes, 's1', 't2')?.review, 'approved');
    const cleared = scenesWithTakeStars([start, other], new Set(['u1']), null, 5000);
    assert.equal(takeOf(cleared.scenes, 's2', 'u1')?.stars, undefined);
  });

  it('an entry that is no take writes nothing; the same stars write nothing', () => {
    const none = scenesWithTakeStars([start], new Set(['someone-else']), 5, 5000);
    assert.equal(none.written, 0);
    assert.equal(none.scenes[0], start);
    const same = scenesWithTakeStars([start], new Set(['t1']), 4, 5000);
    assert.equal(same.written, 0);
    assert.equal(same.scenes[0], start);
  });
});

describe('a note written by a server run is not overwritten by a Gallery rating', () => {
  // What the run sent last of the Scene (its base): the take had no note then.
  const base = sceneRunBaseOf(start);
  const runNote = 'version waiting';
  // The run notes take t1 on its own copy, while the page doesn't have that yet.
  const server = setSceneTakeNotes(start, 't1', { note: runNote }, 3000);

  it('rated in the Gallery first, the run’s patch applied after: both stay', () => {
    const page = scenesWithTakeStars([start], new Set(['t1']), 5, 2000).scenes;
    const merged = sceneFromServerRun(page[0], server, base);
    const rated = merged.scene.takes.find(entry => entry.id === 't1')!;
    assert.equal(rated.stars, 5, 'the Gallery’s stars are yours');
    assert.equal(rated.note, runNote, 'the run’s note lands');
    // The same on the Shot page (serverScenePatch, the Scene not open).
    const applied = serverScenePatch({ activeSceneId: undefined }, page, server, base);
    assert.equal(takeOf(applied.scenes, 's1', 't1')?.stars, 5);
    assert.equal(takeOf(applied.scenes, 's1', 't1')?.note, runNote);
  });

  it('the run’s patch applied first, rated in the Gallery after: the note stays', () => {
    const page = serverScenePatch({ activeSceneId: undefined }, [start], server, base).scenes;
    assert.equal(takeOf(page, 's1', 't1')?.note, runNote);
    const rated = scenesWithTakeStars(page, new Set(['t1']), 2, 4000).scenes;
    assert.equal(takeOf(rated, 's1', 't1')?.stars, 2);
    assert.equal(takeOf(rated, 's1', 't1')?.note, runNote);
  });

  it('a review the run set is left alone too', () => {
    const reviewed = setSceneTakeReview(start, 't1', 'approved', 3000);
    const page = scenesWithTakeStars([start], new Set(['t1']), 1, 2000).scenes;
    const merged = sceneFromServerRun(page[0], reviewed, base);
    const rated = merged.scene.takes.find(entry => entry.id === 't1')!;
    assert.equal(rated.stars, 1);
    assert.equal(rated.review, 'approved');
  });
});

describe('Keep, Reject and the note set from the Gallery (scenesWithTakeChange)', () => {
  const run = (state: 'running' | 'done' | 'handed', sceneId = 's1') =>
    ({ state, items: [{ sceneId, include: true }] }) as never;

  it('Keep keeps the take on its Shot (as Shot does) and raises the revision', () => {
    const { scenes, result } = scenesWithTakeChange([start, other], new Set(['t1']), { kind: 'keep' }, { now: 5000 });
    assert.deepEqual(result, { written: 1 });
    const scene = scenes.find(entry => entry.id === 's1')!;
    assert.equal(scene.keptTakeId, 't1');
    assert.equal(sceneRevOf(scene), 3);
    assert.equal(scenes[1], other);    // Kept by hand, as Shot's Keep: a later run treats it as yours (keptAsYours).
    assert.deepEqual(scene.keptBy, { takeId: 't1', by: 'hand' });
  });

  it('Keep on the kept take changes nothing (never un-keeps it)', () => {
    const { scenes, result } = scenesWithTakeChange([start], new Set(['t3']), { kind: 'keep' });
    assert.deepEqual(result, { written: 0 });
    assert.equal(scenes[0], start);
    assert.equal(scenes[0].keptTakeId, 't3');
  });

  it('Keep on a rejected take restores it, as Shot does', () => {
    const rejected = setSceneTakeReview(start, 't1', 'rejected', 2000);
    const { scenes } = scenesWithTakeChange([rejected], new Set(['t1']), { kind: 'keep' });
    assert.equal(scenes[0].keptTakeId, 't1');
    assert.equal(takeOf(scenes, 's1', 't1')?.review, undefined);
  });

  it('Reject: the kept take is refused and nothing is written; another take is rejected', () => {
    const kept = scenesWithTakeChange([start], new Set(['t3']), { kind: 'review', review: 'rejected' });
    assert.deepEqual(kept.result, { refused: 'kept' });
    assert.equal(kept.scenes[0], start);
    const other1 = scenesWithTakeChange([start], new Set(['t1']), { kind: 'review', review: 'rejected' }, { now: 5000 });
    assert.deepEqual(other1.result, { written: 1 });
    assert.equal(takeOf(other1.scenes, 's1', 't1')?.review, 'rejected');
    assert.equal(takeOf(other1.scenes, 's1', 't1')?.stars, 4, 'its stars stay');
    const back = scenesWithTakeChange(other1.scenes, new Set(['t1']), { kind: 'review', review: null });
    assert.equal(takeOf(back.scenes, 's1', 't1')?.review, undefined);
  });

  it('a copy of the kept take on another Shot: refused for both (all or none)', () => {
    const copy: SavedScene = { ...other, takes: [...other.takes, take('t3', 1500)] };
    const { scenes, result } = scenesWithTakeChange([copy, start], new Set(['t3']), {
      kind: 'review',
      review: 'rejected',
    });
    assert.deepEqual(result, { refused: 'kept' });
    assert.equal(scenes[0], copy);
    assert.equal(takeOf(scenes, 's2', 't3')?.review, undefined);
  });

  it('the note is written while it is still the one shown; the stars and review stay', () => {
    const { scenes, result } = scenesWithTakeChange(
      [start],
      new Set(['t3']),
      { kind: 'note', note: '  hands  fixed ', expected: 'hands wrong' },
      { now: 5000 }
    );
    assert.deepEqual(result, { written: 1 });
    assert.equal(takeOf(scenes, 's1', 't3')?.note, 'hands fixed');
    assert.equal(takeOf(scenes, 's1', 't3')?.stars, 3);
    assert.equal(scenes[0].keptTakeId, 't3');
    assert.equal(sceneRevOf(scenes[0]), 3);
  });

  it('a note a run wrote since it was shown is never written over', () => {
    const runWrote = setSceneTakeNotes(start, 't1', { note: 'version waiting' }, 3000);
    const { scenes, result } = scenesWithTakeChange([runWrote], new Set(['t1']), {
      kind: 'note',
      note: 'mine',
      expected: '',
    });
    assert.deepEqual(result, { refused: 'note-changed', note: 'version waiting' });
    assert.equal(scenes[0], runWrote);
    assert.equal(takeOf(scenes, 's1', 't1')?.note, 'version waiting');
  });

  it('no note is set on a Shot a run is working on; a finished run or another Shot is fine', () => {
    const busy = scenesWithTakeChange([start], new Set(['t1']), { kind: 'note', note: 'mine', expected: '' }, { run: run('running') });
    assert.deepEqual(busy.result, { refused: 'run-busy' });
    assert.equal(busy.scenes[0], start);
    const done = scenesWithTakeChange([start], new Set(['t1']), { kind: 'note', note: 'mine', expected: '' }, { run: run('done') });
    assert.deepEqual(done.result, { written: 1 });
    const handed = scenesWithTakeChange(
      [start],
      new Set(['t1']),
      { kind: 'note', note: 'mine', expected: '' },
      { run: run('handed') }
    );
    assert.deepEqual(handed.result, { refused: 'run-busy' });
    const elsewhere = scenesWithTakeChange([start], new Set(['t1']), { kind: 'note', note: 'mine', expected: '' }, { run: run('running', 's2') });
    assert.deepEqual(elsewhere.result, { written: 1 });
    // Keep and Reject go by the Scene's own merge rule (yours win), as they do in Shot.
    const keep = scenesWithTakeChange([start], new Set(['t1']), { kind: 'keep' }, { run: run('running') });
    assert.deepEqual(keep.result, { written: 1 });
  });

  it('an entry that is no take writes nothing', () => {
    const { scenes, result } = scenesWithTakeChange([start], new Set(['nope']), { kind: 'keep' });
    assert.deepEqual(result, { written: 0 });
    assert.equal(scenes[0], start);
  });
});
