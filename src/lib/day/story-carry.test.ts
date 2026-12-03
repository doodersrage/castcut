import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { carriedStateDropped, carriedStoryState, carryThroughScript, withCarriedState } from './story-carry';
import { takeCheckAdvisories, takeCheckMisses } from './episode-run';
import type { SavedScene } from './scenes';

/** Story state carried forward (Scene brief item 2, 2026-12-03). */
const umbrella = { text: 'the red umbrella', carriesOver: true as const };
const bandage = { text: 'left hand bandaged', carriesOver: true as const };
const once = { text: 'a coffee cup' };
const slot = (id: string, state?: object) => ({ id, label: id, ...(state ? { state } : {}) }) as never;

describe('what a new shot starts with', () => {
  it("the shot before's carried items and story day, at the same time of day, for the same Cast", () => {
    const earlier = [
      { castId: 'mara', slot: slot('morning', { carries: [umbrella, once], changes: [bandage], storyDay: 2 }) },
    ];
    assert.deepEqual(carriedStoryState(earlier, { id: 'morning' }, 'mara'), {
      carries: [umbrella],
      changes: [bandage],
      storyDay: 2,
    });
    // Another time of day, or another Cast: nothing.
    assert.equal(carriedStoryState(earlier, { id: 'night' }, 'mara'), undefined);
    assert.equal(carriedStoryState(earlier, { id: 'morning' }, 'tomas'), undefined);
    // A shot with state of its own keeps it.
    const own = slot('morning', { carries: [{ text: 'a book' }] });
    assert.equal(withCarriedState(own, earlier, 'mara'), own);
  });

  it('taken off a shot, it ends there: the next new shot reads that one', () => {
    const earlier = [
      { castId: 'mara', slot: slot('morning', { carries: [umbrella] }) },
      { castId: 'mara', slot: slot('morning', { carries: [] }) },
    ];
    assert.equal(carriedStoryState(earlier, { id: 'morning' }, 'mara'), undefined);
  });

  it("several made at once (Prepare a run): each reads the one before it, an existing Scene or one just drafted", () => {
    const script = {
      source: 'INT. KITCHEN - MORNING\n\nShe opens the door.\n\nINT. HALL - MORNING\n\nShe walks.\n',
      shots: [
        { id: 'a', sceneId: 'int-kitchen-morning', purpose: 'action' as const, framing: 'full' as const, who: [], seconds: 3, madeSceneId: 'sa' },
        { id: 'b', sceneId: 'int-kitchen-morning', purpose: 'action' as const, framing: 'head' as const, who: [], seconds: 3 },
        { id: 'c', sceneId: 'int-hall-morning', purpose: 'action' as const, framing: 'full' as const, who: [], seconds: 3 },
      ],
    };
    const scenes = [{ id: 'sa', castId: 'mara', name: '1A', slot: slot('morning', { carries: [umbrella] }), takes: [], createdAt: 1, updatedAt: 1 } as unknown as SavedScene];
    const out = carryThroughScript(script, scenes, new Map([['b', slot('morning')], ['c', slot('morning')]]), 'mara');
    assert.deepEqual((out.get('b') as unknown as { state?: unknown }).state, { carries: [umbrella] });
    assert.deepEqual((out.get('c') as unknown as { state?: unknown }).state, { carries: [umbrella] });
  });
});

describe("a take's note when a carried item is missing", () => {
  const scene = (id: string, state?: object, time = 'morning') =>
    ({ id, castId: 'mara', name: id, slot: slot(time, state) }) as never;

  it("is Cut's own rule: the same story time, the shot before's carried item missing here", () => {
    assert.deepEqual(carriedStateDropped(scene('1B', { storyDay: 1 }), [scene('1A', { carries: [umbrella], storyDay: 1 })]), [
      'the red umbrella (from 1A)',
    ]);
    // Kept on this shot, another story day, another time: nothing.
    assert.deepEqual(carriedStateDropped(scene('1B', { carries: [umbrella] }), [scene('1A', { carries: [umbrella] })]), []);
    assert.deepEqual(carriedStateDropped(scene('1B', { storyDay: 2 }), [scene('1A', { carries: [umbrella], storyDay: 1 })]), []);
    assert.deepEqual(carriedStateDropped(scene('1B', {}, 'night'), [scene('1A', { carries: [umbrella] })]), []);
  });

  it('is a note for review, never a miss', () => {
    const checks = { at: 1, stateDropped: 'the red umbrella (from 1A)' };
    assert.deepEqual(takeCheckMisses(checks), []);
    assert.ok(takeCheckAdvisories(checks).some(note => /carried over and not on this shot: the red umbrella/.test(note)));
  });
});
