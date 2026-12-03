import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  animaticReady,
  animateEstimate,
  chosenAnimateScenes,
  clipSecondsOn,
  CLIP_SECONDS_GUESS,
  shortAnimaticShots,
} from './animatic-review';
import { animateChosenRun, runFromScript } from './scene-run';

const scene = (id: string, slot: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    castId: 'c',
    name: id,
    slot: { id: 'evening', label: 'Evening', sceneHints: 'reading' },
    takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: '/x.png', at: 1 }],
    keptTakeId: `${id}-t`,
    fromScript: { scriptId: 'script-1', sceneId: 'sc' },
    fromDaySlot: slot,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  }) as never;

describe('Short’s review before animating', () => {
  const slots = [
    { id: 'morning' as never, label: 'Morning' },
    { id: 'evening' as never, label: 'Evening' },
  ];
  const scenes = [
    scene('b', 'evening'),
    scene('a', 'morning', {
      slot: { id: 'evening', label: 'x', sceneHints: 'pours coffee', line: 'Morning.' },
    }),
    scene('other', 'morning', { fromScript: { scriptId: 'script-2', sceneId: 's' } }),
  ];

  it('lists the short’s shots in the board’s order: kept, with a line or not, no clip yet', () => {
    const shots = shortAnimaticShots(scenes, 'script-1', slots);
    assert.deepEqual(
      shots.map(shot => [shot.sceneId, shot.label, shot.line, shot.kept, shot.clip]),
      [
        ['a', 'Morning', true, true, false],
        ['b', 'Evening', false, true, false],
      ]
    );
    assert.equal(animaticReady(shots), true);
  });

  it('not ready while a shot has no kept still, or when every one has its clip', () => {
    assert.equal(
      animaticReady(shortAnimaticShots([scene('a', 'morning', { keptTakeId: undefined })], 'script-1', slots)),
      false
    );
    const clipped = scene('a', 'morning', {
      takes: [{ id: 'a-t', promptId: 'a-t', imageUrl: '/x.png', clipUrl: '/c.mp4', at: 1 }],
    });
    assert.equal(animaticReady(shortAnimaticShots([clipped], 'script-1', slots)), false);
  });

  it('estimates the lines and every shot; a moment left as stills is not animated', () => {
    const shots = shortAnimaticShots(scenes, 'script-1', slots);
    assert.deepEqual(
      animateEstimate(shots, shot => (shot.line ? 150 : 120)),
      { lines: { count: 1, sec: 150 }, all: { count: 2, sec: 270 } }
    );
    assert.deepEqual(chosenAnimateScenes(shots, new Set(['evening'])), ['a']);
    assert.deepEqual(chosenAnimateScenes(shots, new Set()), ['a', 'b']);
  });

  it('the chosen takes animated on the server, every one picked, the short cut after', () => {
    const run = {
      ...runFromScript({ script: { id: 'script-1', castId: 'c', name: 'S', source: '', updatedAt: 1, createdAt: 1 } as never, scenes: [] }),
      items: [
        { sceneId: 'a', include: false },
        { sceneId: 'b', include: false },
      ],
      auto: { keep: true, redo: 1, animate: false, animateOnly: 'lines' as const },
    };
    const next = animateChosenRun(run, ['b'], 5);
    assert.deepEqual(next.items, [{ sceneId: 'b', include: true }]);
    assert.equal(next.onServer, true);
    assert.equal(next.skipKept, true);
    assert.equal(next.auto?.animate, true);
    assert.equal(next.auto?.animateOnly, undefined, 'picked by hand: line or not');
    assert.equal(next.auto?.cutWhenDone, true);
    assert.equal(next.state, 'prepared');
  });
});

describe('a clip’s time', () => {
  it('this machine’s median on that engine, else the guess for its family', () => {
    const done = (model: string, sec: number, at: number) => ({ model, status: 'completed', renderDurationMs: sec * 1000, completedAt: at });
    assert.equal(clipSecondsOn('wan-x', [done('wan-x', 100, 1), done('wan-x', 300, 2), done('wan-x', 200, 3), done('other', 5, 4)]), 200);
    assert.equal(clipSecondsOn('wan-x', []), CLIP_SECONDS_GUESS.wan);
  });
});
