import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildFilmTree,
  buildTakeIndex,
  filmPlacement,
  placeFilms,
  scriptsOfFilm,
  traceFilmScripts,
  type FilmTreeScript,
  type FilmTreeShot,
} from './film-tree';

const script = (id: string, scenes: string[], planned: string[] = []): FilmTreeScript => ({
  id,
  castId: 'c1',
  name: id,
  scenes: scenes.map(s => ({ id: s, heading: `INT. ${s.toUpperCase()}` })),
  plannedShotIds: planned,
});

const shot = (
  id: string,
  extra: Partial<FilmTreeShot> & { takeIds?: string[] } = {}
): FilmTreeShot => {
  const { takeIds = [`${id}-t1`], ...rest } = extra;
  return {
    id,
    name: id,
    castId: 'c1',
    takes: takeIds.map(t => ({ id: t, promptId: `p-${t}`, at: 1 })),
    createdAt: 1,
    ...rest,
  };
};

describe('buildFilmTree', () => {
  it('puts Shots in their script scene in planned order, and keeps the rest listed', () => {
    const s1 = script('s1', ['a', 'b'], ['p2', 'p1']);
    const shots = [
      shot('x1', { scriptId: 's1', scriptSceneId: 'a', plannedShotId: 'p1', createdAt: 1 }),
      shot('x2', { scriptId: 's1', scriptSceneId: 'a', plannedShotId: 'p2', createdAt: 2 }),
      shot('x3', { scriptId: 's1', scriptSceneId: 'gone', createdAt: 3 }),
      shot('hand', { createdAt: 4 }),
      shot('old', { scriptId: 'deleted-script', createdAt: 5 }),
    ];
    const tree = buildFilmTree(shots, [s1]).get('c1')!;
    assert.deepEqual(
      tree.scripts[0].scenes[0].shots.map(s => s.id),
      ['x2', 'x1']
    );
    const other = tree.scripts[0].scenes.find(s => s.id === '')!;
    assert.deepEqual(
      other.shots.map(s => s.id),
      ['x3']
    );
    assert.deepEqual(
      tree.noScript.map(n => [n.shot.id, n.reason]),
      [
        ['hand', 'never'],
        ['old', 'deleted'],
      ]
    );
  });

  it('never drops a Shot: every Shot is in a scene or the no-script list', () => {
    const shots = [
      shot('a'),
      shot('b', { scriptId: 'nope' }),
      shot('c', { scriptId: 's1', scriptSceneId: 'a' }),
    ];
    const tree = buildFilmTree(shots, [script('s1', ['a'])]).get('c1')!;
    const inTree = tree.scripts.flatMap(n => n.scenes.flatMap(s => s.shots)).length;
    assert.equal(inTree + tree.noScript.length, 3);
  });
});

describe('buildTakeIndex', () => {
  it('answers by id, prompt id, clip prompt id and clip URL', () => {
    const s = shot('x1', { scriptId: 's1' });
    s.takes[0].clipPromptId = 'clip-1';
    s.takes[0].clipUrl = '/clip.mp4';
    const index = buildTakeIndex([s]);
    assert.equal(index.byKey.get('x1-t1')?.role, 'still');
    assert.equal(index.byKey.get('p-x1-t1')?.shotId, 'x1');
    assert.partialDeepStrictEqual(index.byKey.get('clip-1'), { role: 'clip', scriptId: 's1' });
    assert.equal(index.byClipUrl.get('/clip.mp4')?.takeId, 'x1-t1');
  });

  it('a take on two Shots: the Shot that keeps it wins, else the one made first', () => {
    const a = shot('a', { takeIds: ['t'], createdAt: 1 });
    const b = shot('b', { takeIds: ['t'], createdAt: 2, keptTakeId: 't' });
    assert.equal(buildTakeIndex([a, b]).byKey.get('t')?.shotId, 'b');
    assert.equal(buildTakeIndex([a, { ...b, keptTakeId: undefined }]).byKey.get('t')?.shotId, 'a');
  });
});

describe('scriptsOfFilm', () => {
  const shots = [shot('x1', { scriptId: 's1' }), shot('x2', { scriptId: 's2' }), shot('hand')];
  shots[1].takes[0].clipUrl = '/two.mp4';
  const index = buildTakeIndex(shots);

  it('traces one script, several, none, and partly traced', () => {
    assert.partialDeepStrictEqual(traceFilmScripts([{ entryId: 'x1-t1' }], index), {
      scriptIds: ['s1'],
      untraced: 0,
    });
    const several = traceFilmScripts([{ entryId: 'x1-t1' }, { entryId: 'p-x2-t1' }], index);
    assert.deepEqual(several.scriptIds, ['s1', 's2']);
    assert.equal(filmPlacement(several), 'across');
    const partly = traceFilmScripts(
      [{ entryId: 'x1-t1' }, { entryId: 'nope' }, { entryId: 'hand-t1' }],
      index
    );
    assert.partialDeepStrictEqual(partly, { scriptIds: ['s1'], untraced: 2, total: 3 });
    assert.equal(filmPlacement(traceFilmScripts([{ entryId: 'nope' }], index)), 'none');
    assert.partialDeepStrictEqual(traceFilmScripts([], index), { scriptIds: [], total: 0 });
  });

  it('traces a clip shot by its still, its clip prompt id or its clip URL', () => {
    assert.deepEqual(traceFilmScripts([{ stillEntryId: 'x1-t1' }], index).scriptIds, ['s1']);
    assert.deepEqual(traceFilmScripts([{ url: '/two.mp4' }], index).scriptIds, ['s2']);
    assert.equal(traceFilmScripts([{ url: '/unknown.mp4' }], index).untraced, 1);
  });

  it('reads the film record first, and traces only when the record cannot place the film', () => {
    const one = [{ entryId: 'x1-t1' }];
    assert.partialDeepStrictEqual(scriptsOfFilm(one, index, ['s9']), {
      scriptIds: ['s9'],
      from: 'record',
    });
    assert.partialDeepStrictEqual(scriptsOfFilm(one, index, []), { scriptIds: [], from: 'record' });
    assert.partialDeepStrictEqual(scriptsOfFilm(one, index, null), {
      scriptIds: ['s1'],
      from: 'tracing',
    });
    assert.equal(scriptsOfFilm(one, index).from, 'tracing');
  });

  it('record and tracing agree where both can answer (the agreement fixture)', () => {
    const films = [
      { shots: [{ entryId: 'x1-t1' }], record: ['s1'] },
      { shots: [{ entryId: 'x1-t1' }, { entryId: 'p-x2-t1' }], record: ['s1', 's2'] },
    ];
    for (const film of films) {
      const traced = traceFilmScripts(film.shots, index).scriptIds;
      assert.deepEqual([...traced].sort(), [...film.record].sort());
    }
  });
});

describe('placeFilms', () => {
  const shots = [shot('x1', { scriptId: 's1' }), shot('x2', { scriptId: 's2' })];
  const index = buildTakeIndex(shots);

  it('puts a film in its script, across scripts with pointers, or with none', () => {
    const placed = placeFilms(
      [
        { id: 'f1', shots: [{ entryId: 'x1-t1' }] },
        { id: 'f2', shots: [{ entryId: 'x1-t1' }, { entryId: 'x2-t1' }] },
        { id: 'f3', shots: [{ entryId: 'nope' }] },
        { id: 'f4', shots: [] },
      ],
      index,
      new Set(['s1', 's2'])
    );
    assert.deepEqual(
      placed.inScript.get('s1')?.map(f => f.id),
      ['f1']
    );
    assert.deepEqual(
      placed.across.map(f => f.id),
      ['f2']
    );
    assert.deepEqual(
      placed.pointers.get('s2')?.map(f => f.id),
      ['f2']
    );
    assert.deepEqual(
      placed.none.map(f => f.id),
      ['f3', 'f4']
    );
  });

  it('a film naming a deleted script counts it as untraced, never as a chip', () => {
    const placed = placeFilms([{ id: 'f', shots: [{ entryId: 'x1-t1' }] }], index, new Set());
    assert.partialDeepStrictEqual(placed.none[0].scripts, { scriptIds: [], untraced: 1 });
  });
});
