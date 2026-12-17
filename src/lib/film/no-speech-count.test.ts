/**
 * The read-only "no speech" count (speech-recheck review item 2): made-up Scenes, scripts and
 * cuts — an old-shape cut, a malformed one, a saved version, pins, and the server's and this
 * browser's "no speech" clips overlapping (each counted once).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeSavedScenes } from '../day/scenes';
import type { SavedScript } from '../day/scene-scripts';
import type { CutToolCache } from './cut-room';
import { browserNoSpeechUrls, countNoSpeech, noSpeechCuts } from './no-speech-count';

const scene = (id: string, castId: string, createdAt: number, line: string, scriptId?: string) => ({
  id,
  castId,
  name: id,
  slot: { id: 'evening', label: id, location: 'hallway', ...(line ? { line } : {}) },
  takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, clipUrl: `/${id}.mp4`, at: 1 }],
  keptTakeId: `${id}-t`,
  createdAt,
  updatedAt: createdAt,
  ...(scriptId ? { fromScript: { scriptId, sceneId: `${scriptId}-scene`, shotId: `${id}-shot` } } : {}),
});
const scenes = normalizeSavedScenes([
  scene('a1', 'c1', 1, 'Hello there.', 'S1'),
  scene('a2', 'c1', 2, 'Goodbye.', 'S1'),
  scene('q1', 'c1', 3, ''), // a quiet clip: no line, not a talking clip
  scene('l1', 'c1', 4, 'Over here.'),
  scene('x1', 'c2', 5, 'Elsewhere.'),
]);
const scripts = [
  {
    id: 'S1',
    castId: 'c1',
    name: 'S1',
    source: '',
    updatedAt: 1,
    shots: [
      { id: 'a1-shot', madeSceneId: 'a1' },
      { id: 'a2-shot', madeSceneId: 'a2' },
    ],
  },
] as unknown as SavedScript[];
const base = { activeCastId: 'c1', scripts, scenes, dayShort: undefined, day: null, story: null };
const lines = (urls: string[], value = 'none') =>
  Object.fromEntries(urls.map(url => [`line-span-v4:${url}`, value]));

describe('the "no speech" count', () => {
  it('server and browser clips overlapping are counted once; the browser’s extras apart', () => {
    assert.deepEqual(
      browserNoSpeechUrls({
        ...lines(['/a1.mp4', '/l1.mp4']),
        'line-span-v4:/a2.mp4': '{"startSec":0.2,"endSec":1}',
        'narration:woman:Hi': '/hi.wav',
      }),
      ['/a1.mp4', '/l1.mp4']
    );
    const count = countNoSpeech({
      serverUrls: ['/a1.mp4', '/gone.mp4'],
      serverRows: 12,
      serverCap: 20000,
      browserLines: { ...lines(['/a1.mp4', '/l1.mp4']), 'narration:x': '/x.wav' },
      cuts: [],
    });
    assert.equal(count.server, 2);
    assert.equal(count.browserOnly, 1);
    assert.equal(count.serverRows, 12);
    assert.equal(count.browserRows, 3);
    assert.equal(count.browserCap, 4000);
  });

  it('a new cut, its Tight lines on, a version, and Cast c2: each cut once, pinned apart', () => {
    const stored: CutToolCache = {
      scriptsModel: 2,
      castScripts: { c1: { scripts: ['S1'], loose: true } },
      options: {
        tightLines: true,
        shotEdits: { shots: { 'scenes:a1': { pin: { url: '/a1.mp4', kind: 'clip', at: 1 } } } },
      } as unknown as CutToolCache['options'],
      versions: [
        {
          id: 'v1',
          name: 'Short one',
          savedAt: 2,
          scripts: ['S1'],
          loose: false,
          options: {} as unknown as NonNullable<CutToolCache['versions']>[number]['options'],
        },
      ],
    };
    const cuts = noSpeechCuts({ ...base, stored });
    // Two cuts (the current one and the version) × two Casts (c1, c2).
    assert.equal(cuts.length, 4);
    const count = countNoSpeech({
      serverUrls: ['/a1.mp4'],
      serverRows: 1,
      serverCap: 20000,
      browserLines: lines(['/l1.mp4']),
      cuts,
    });
    // c1's current cut plays a1 (pinned) and l1 (loose); its version a1 only (loose off, and the
    // version's own options: no pin, Tight lines off); c2's play x1 only.
    assert.deepEqual(
      { cuts: count.cuts, tight: count.cutsTightLines, shots: count.shots, pinned: count.pinned, notPinned: count.notPinned },
      { cuts: 2, tight: 1, shots: 3, pinned: 1, notPinned: 2 }
    );
  });

  it('an old-shape cut (v4.4.0: no script choice) reads every kept Scene of the Cast', () => {
    const cuts = noSpeechCuts({ ...base, stored: { editedAt: 5, sources: ['scenes'] } });
    const count = countNoSpeech({
      serverUrls: ['/a2.mp4', '/x1.mp4'],
      serverRows: 2,
      serverCap: 20000,
      browserLines: {},
      cuts,
    });
    assert.deepEqual([count.cuts, count.shots, count.pinned, count.cutsTightLines], [2, 2, 0, 0]);
  });

  it('a malformed cut is read as far as it can be, never thrown on', () => {
    const stored = {
      castScripts: 'nope',
      versions: [null, 7, { id: 'v', name: 'v', savedAt: 1, options: 'bad' }],
      options: { shotEdits: { shots: 'bad' } },
      extras: 'bad',
    } as unknown as CutToolCache;
    const cuts = noSpeechCuts({ ...base, stored });
    const count = countNoSpeech({
      serverUrls: ['/l1.mp4'],
      serverRows: 1,
      serverCap: 20000,
      browserLines: {},
      cuts,
    });
    assert.ok(count.cuts >= 1);
    assert.equal(count.pinned, 0);
  });

  it('nothing kept as "no speech": nothing counted', () => {
    const count = countNoSpeech({
      serverUrls: [],
      serverRows: 0,
      serverCap: 20000,
      browserLines: lines(['/a1.mp4'], '{"startSec":0,"endSec":1}'),
      cuts: noSpeechCuts({ ...base, stored: {} }),
    });
    assert.deepEqual([count.server, count.browserOnly, count.cuts, count.shots], [0, 0, 0, 0]);
  });
});
