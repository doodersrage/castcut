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
import {
  browserNoSpeechUrls,
  countNoSpeech,
  noSpeechCuts,
  noSpeechKeysToAsk,
} from './no-speech-count';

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

const server = (noSpeech: number, rows = 0) => ({ available: true, noSpeech, rows, cap: 20000 });
/** The server's answer for asked keys: `line-span-v4:<url>` → value. */
const kept = (entries: Record<string, string>) =>
  Object.fromEntries(Object.entries(entries).map(([url, value]) => [`line-span-v4:${url}`, value]));

describe('the "no speech" count', () => {
  it('this browser’s extras: its "none" keys the server has nothing for (each once)', () => {
    assert.deepEqual(
      browserNoSpeechUrls({
        ...lines(['/a1.mp4', '/l1.mp4']),
        'line-span-v4:/a2.mp4': '{"startSec":0.2,"endSec":1}',
        'narration:woman:Hi': '/hi.wav',
      }),
      ['/a1.mp4', '/l1.mp4']
    );
    const count = countNoSpeech({
      server: server(2, 12),
      serverValues: kept({ '/a1.mp4': 'none' }),
      browserLines: { ...lines(['/a1.mp4', '/l1.mp4']), 'narration:x': '/x.wav' },
      cuts: [],
    });
    assert.equal(count.server, 2);
    assert.equal(count.browserOnly, 1);
    assert.equal(count.serverRows, 12);
    // Its spans don’t count toward the lines’ limit (#511).
    assert.equal(count.browserRows, 1);
    assert.equal(count.browserCap, 4000);
    assert.equal(count.serverAvailable, true);
  });

  it('Cut’s precedence: a span on the server beats this browser’s "none", counted nowhere', () => {
    const cuts = noSpeechCuts({
      ...base,
      stored: { scriptsModel: 2, castScripts: { c1: { scripts: ['S1'], loose: true } }, options: { tightLines: true } } as unknown as CutToolCache,
    });
    const count = countNoSpeech({
      server: server(0),
      serverValues: kept({ '/l1.mp4': '{"startSec":0.1,"endSec":1.2}' }),
      browserLines: lines(['/l1.mp4']),
      cuts,
    });
    assert.deepEqual(
      [count.browserOnly, count.cuts, count.clips, count.shots],
      [0, 0, 0, 0]
    );
    // The same browser "none" with nothing on the server: it is what Cut uses.
    const alone = countNoSpeech({ server: server(0), serverValues: {}, browserLines: lines(['/l1.mp4']), cuts });
    assert.deepEqual([alone.browserOnly, alone.cuts, alone.clips, alone.shots], [1, 1, 1, 1]);
  });

  it('asks the server only about addresses the page has: its cuts’ talking clips and its own "none" keys', () => {
    const cuts = noSpeechCuts({ ...base, stored: {} });
    assert.deepEqual(noSpeechKeysToAsk(cuts, lines(['/elsewhere.mp4'])).sort(), [
      'line-span-v4:/a1.mp4',
      'line-span-v4:/a2.mp4',
      'line-span-v4:/elsewhere.mp4',
      'line-span-v4:/l1.mp4',
      'line-span-v4:/x1.mp4',
    ]);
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
      server: server(1, 1),
      serverValues: kept({ '/a1.mp4': 'none' }),
      browserLines: lines(['/l1.mp4']),
      cuts,
    });
    // c1's current cut plays a1 (pinned) and l1 (loose); its version a1 only (loose off, and the
    // version's own options: no pin, Tight lines off); c2's play x1 only.
    assert.deepEqual(
      {
        cuts: count.cuts,
        tight: count.cutsTightLines,
        clips: count.clips,
        shots: count.shots,
        pinned: count.pinned,
        notPinned: count.notPinned,
      },
      { cuts: 2, tight: 1, clips: 2, shots: 3, pinned: 1, notPinned: 2 }
    );
  });

  it('a board clip plays in every Cast’s cut: one different clip, a shot in each cut', () => {
    const day = {
      slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', line: 'Good morning.' }],
      stills: [
        {
          slotId: 'morning',
          status: 'completed',
          imageUrl: '/m.png',
          promptId: 'm',
          clipStatus: 'completed',
          clipUrl: '/board.mp4',
          clipPromptId: 'm-clip',
        },
      ],
    } as unknown as Parameters<typeof noSpeechCuts>[0]['day'];
    const cuts = noSpeechCuts({ ...base, scenes: [], stored: { editedAt: 5, sources: ['day'] }, day });
    // Cast c1 (active) and c2 (its choice kept in Cut): both cuts play the board.
    const withC2 = noSpeechCuts({
      ...base,
      scenes: [],
      stored: { editedAt: 5, sources: ['day'], castScripts: { c2: { scripts: [], loose: true } } } as unknown as CutToolCache,
      day,
    });
    const count = countNoSpeech({
      server: server(1),
      serverValues: kept({ '/board.mp4': 'none' }),
      browserLines: {},
      cuts: withC2,
    });
    assert.equal(cuts.length, 1);
    assert.equal(withC2.length, 2);
    assert.deepEqual([count.cuts, count.clips, count.shots], [2, 1, 2]);
  });

  it('an old-shape cut (v4.4.0: no script choice) reads every kept Scene of the Cast', () => {
    const cuts = noSpeechCuts({ ...base, stored: { editedAt: 5, sources: ['scenes'] } });
    const count = countNoSpeech({
      server: server(2, 2),
      serverValues: kept({ '/a2.mp4': 'none', '/x1.mp4': 'none' }),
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
      server: server(1, 1),
      serverValues: kept({ '/l1.mp4': 'none' }),
      browserLines: {},
      cuts,
    });
    assert.ok(count.cuts >= 1);
    assert.equal(count.pinned, 0);
  });

  it('server storage off: said, and only this browser counted', () => {
    const count = countNoSpeech({
      server: { available: false, noSpeech: 0, rows: 0, cap: 20000 },
      serverValues: {},
      browserLines: lines(['/a1.mp4']),
      cuts: noSpeechCuts({ ...base, stored: {} }),
    });
    assert.deepEqual([count.serverAvailable, count.browserOnly, count.cuts, count.clips], [false, 1, 1, 1]);
  });

  it('nothing kept as "no speech": nothing counted', () => {
    const count = countNoSpeech({
      server: server(0),
      serverValues: {},
      browserLines: lines(['/a1.mp4'], '{"startSec":0,"endSec":1}'),
      cuts: noSpeechCuts({ ...base, stored: {} }),
    });
    assert.deepEqual([count.server, count.browserOnly, count.cuts, count.shots], [0, 0, 0, 0]);
  });
});
