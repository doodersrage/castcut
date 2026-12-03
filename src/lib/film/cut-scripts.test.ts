import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  aliasedCutEdits,
  aliasedCutKey,
  cutKeyAliases,
  cutScriptShots,
  cutScriptsChoice,
  looseScenes,
} from './cut-scripts';
import type { KeyedShot } from './cut-plan';
import type { SavedScene } from '../day/scenes';

/** Cut's sources as scripts (Scene brief item 4, 2026-12-03). */
const scene = (id: string, extra: Partial<SavedScene> = {}): SavedScene =>
  ({
    id,
    castId: 'mara',
    name: id,
    slot: { id: 'morning', label: 'Morning' },
    takes: [],
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  }) as SavedScene;
const kept = (id: string, take: string, extra: Partial<SavedScene> = {}) =>
  scene(id, { takes: [{ id: take, promptId: take, imageUrl: `/${take}.png`, at: 1 }], keptTakeId: take, ...extra });

const short = { id: 'short', castId: 'mara', updatedAt: 5, shots: [{ id: 'k~1', sceneId: 'int-k', purpose: 'action' as const, framing: 'full' as const, who: [], seconds: 3, madeSceneId: 'card' }] };
const episode = { id: 'ep', castId: 'mara', updatedAt: 9, shots: [{ id: 'b~1', sceneId: 'int-b', purpose: 'action' as const, framing: 'full' as const, who: [], seconds: 3, madeSceneId: 'ep-1' }, { id: 'b~2', sceneId: 'int-b', purpose: 'action' as const, framing: 'head' as const, who: [], seconds: 2 }] };
const other = { id: 'other', castId: 'tomas', updatedAt: 1, shots: [] };
const scenes = [
  kept('card', 'card-t', { fromScript: { scriptId: 'short', sceneId: 'int-k', shotId: 'k~1' }, fromDaySlot: 'morning' }),
  kept('ep-1', 'ep-t', { fromScript: { scriptId: 'ep', sceneId: 'int-b', shotId: 'b~1' } }),
  kept('loose-1', 'l-t'),
  scene('loose-2'),
];

describe('what a cut plays, read from what earlier releases stored', () => {
  const base = { castId: 'mara', shortScriptId: 'short', scripts: [short, episode, other], scenes };
  it('stored as scripts: as stored (another Cast’s or a gone one dropped)', () => {
    assert.deepEqual(cutScriptsChoice({ ...base, stored: { scripts: ['ep', 'gone', 'other', 'short'], loose: false } }), {
      scripts: ['ep', 'short'],
      loose: false,
    });
  });
  it('Short: its short; Scenes for one script: that script; the animatic: its script', () => {
    assert.deepEqual(cutScriptsChoice({ ...base, stored: { sources: ['day'] } }), { scripts: ['short'], loose: false });
    assert.deepEqual(cutScriptsChoice({ ...base, stored: { sources: ['scenes'], scenesScriptId: 'ep' } }), { scripts: ['ep'], loose: false });
    assert.deepEqual(cutScriptsChoice({ ...base, stored: { sources: ['script'], scriptId: 'ep' } }), { scripts: ['ep'], loose: false });
  });
  it("the Cast's Scenes: every script with a kept shot (newest first) and the loose shots; nothing picked: everything", () => {
    assert.deepEqual(cutScriptsChoice({ ...base, stored: { sources: ['scenes'] } }), { scripts: ['ep', 'short'], loose: true });
    assert.deepEqual(cutScriptsChoice({ ...base, stored: {} }), { scripts: ['short', 'ep'], loose: true });
    // Short and Scenes both on (an old cut that played the short twice): the short once.
    assert.deepEqual(cutScriptsChoice({ ...base, stored: { sources: ['day', 'scenes'], scenesScriptId: 'short' } }).scripts, ['short']);
  });
  it('loose shots are the Cast’s Scenes with no script', () => {
    assert.deepEqual(looseScenes(scenes, 'mara').map(entry => entry.id), ['loose-1', 'loose-2']);
  });
});

describe('a script in a cut', () => {
  it('its made shots as their kept takes, an unfinished one as its card, in the script’s order', () => {
    const made: KeyedShot[] = [{ key: 'ep-1', title: '1A', url: '/ep-t.png', kind: 'still', sceneGroup: 'ep|int-b' }];
    const cards = new Map<string, KeyedShot>([
      ['b.1', { key: 'b.1', title: '1A card', url: 'card-1', kind: 'still' }],
      ['b.2', { key: 'b.2', title: '1B card', url: 'card-2', kind: 'still' }],
    ]);
    const rows = [
      {
        scene: { id: 'int-b', heading: 'INT. B', place: 'B' },
        cards: [
          { shot: episode.shots[0]!, label: '1A', kind: 'Establishing', text: '', sceneId: 'ep-1' },
          { shot: episode.shots[1]!, label: '1B', kind: 'Action', text: '' },
        ],
      },
    ];
    assert.deepEqual(
      cutScriptShots({ rows, made, cards }).map(shot => `${shot.key}|${shot.url}`),
      ['scenes:ep-1|/ep-t.png', 'script:b.2|card-2']
    );
  });
});

describe('edits made under earlier keys open unchanged', () => {
  const aliases = cutKeyAliases({
    scripts: [short, episode],
    scenes,
    board: { scriptId: 'short', stills: [{ slotId: 'morning', promptId: 'card-t' }] },
  });
  it('Short’s moment → the Scene its still came from; an animatic card → its kept Scene', () => {
    assert.equal(aliasedCutKey('day:morning', aliases), 'scenes:card');
    assert.equal(aliasedCutKey('morning', aliases), 'scenes:card');
    assert.equal(aliasedCutKey('script:b.1', aliases), 'scenes:ep-1');
    // Not made yet: still a card. A copy keeps its suffix. Story's and added shots' as they are.
    assert.equal(aliasedCutKey('script:b.2', aliases), 'script:b.2');
    assert.equal(aliasedCutKey('day:morning~2', aliases), 'scenes:card~2');
    assert.equal(aliasedCutKey('story:beat-1@0', aliases), 'story:beat-1@0');
    assert.equal(aliasedCutKey('x:card', aliases), 'x:card');
  });

  it('a stored edit — order, trims, pins, poster, match-to, bridges and copies — reads under today’s keys', () => {
    const pin = { url: '/card-t.png', kind: 'still' as const };
    const out = aliasedCutEdits(
      {
        shotEdits: {
          order: ['story:beat-1@0', 'day:morning', 'script:b.1', 'x:card', 'day:morning~2'],
          shots: { 'day:morning': { trimStartSec: 1, pin } as never, 'x:card': { holdSec: 2 } as never },
          poster: { key: 'day:morning', atSec: 1 },
        },
        matchToKey: 'script:b.1',
        extras: [
          { key: 'x:card', kind: 'text', text: 'Hi' },
          { key: 'day:morning~2', kind: 'copy', of: 'day:morning' },
          { key: 'x:b', kind: 'bridge', from: 'day:morning', to: 'script:b.1', status: 'done' as never, toWas: 'script:b.1' },
        ],
      },
      aliases
    );
    assert.deepEqual(out.shotEdits?.order, ['story:beat-1@0', 'scenes:card', 'scenes:ep-1', 'x:card', 'scenes:card~2']);
    assert.deepEqual(Object.keys(out.shotEdits?.shots ?? {}).sort(), ['scenes:card', 'x:card']);
    assert.deepEqual((out.shotEdits?.shots?.['scenes:card'] as { pin?: unknown }).pin, pin);
    assert.deepEqual(out.shotEdits?.poster, { key: 'scenes:card', atSec: 1 });
    assert.equal(out.matchToKey, 'scenes:ep-1');
    assert.deepEqual(out.extras?.[1], { key: 'day:morning~2', kind: 'copy', of: 'scenes:card' });
    assert.deepEqual(out.extras?.[2], { key: 'x:b', kind: 'bridge', from: 'scenes:card', to: 'scenes:ep-1', status: 'done', toWas: 'scenes:ep-1' });
    assert.deepEqual(out.dropped, []);
  });

  it('a version that played a take twice (Scenes and the animatic): once, the other edit said', () => {
    const out = aliasedCutEdits(
      { shotEdits: { order: ['scenes:ep-1', 'script:b.1'], shots: { 'script:b.1': { holdSec: 4 } as never, 'scenes:ep-1': { holdSec: 2 } as never } } },
      aliases
    );
    assert.deepEqual(out.shotEdits?.order, ['scenes:ep-1']);
    assert.deepEqual(out.shotEdits?.shots, { 'scenes:ep-1': { holdSec: 2 } });
    assert.deepEqual(out.dropped, ['script:b.1']);
  });
});
