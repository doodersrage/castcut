import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RoleplayStoryBeat } from '../story/roleplay';
import type { RoleplayToolCache } from '../play/settings';
import { nextRunStep, runFromScript } from './scene-run';
import { storyAsScript, storyBeatSceneId, storySceneAwaitsCheck } from './story-as-script';

// A Story taken to Script, in a run (Story brief item 1; the owner's default, 2026-12-11): a
// Scene whose Story still didn't come over — not in the Gallery, withheld, or waiting for the
// adult check — is never rendered over. The run leaves it out; it waits for its check.

const pic = (name: string) => `/api/comfyui/view?filename=${name}.png`;

function beat(n: number): RoleplayStoryBeat {
  return {
    id: `b${n}`,
    at: n,
    title: `Scene ${n}`,
    blurb: `She waits at a café table. Scene ${n}.`,
    castId: 'cast-a',
    promptId: `p${n}`,
    imageUrl: pic(`s${n}`),
    stillStatus: 'completed',
  } as RoleplayStoryBeat;
}

function taken() {
  const out = storyAsScript({
    story: { story: [beat(1), beat(2), beat(3), beat(4)] } as RoleplayToolCache,
    castId: 'cast-a',
    leadName: 'Lead',
    title: 'T',
    gallery: [
      // Scene 1: in the Gallery, clear — its kept take.
      { promptId: 'p1', status: 'completed', imageUrl: pic('s1') },
      // Scene 2: no Gallery entry — not taken.
      // Scene 3: waiting for the adult check.
      { promptId: 'p3', status: 'completed', imageUrl: pic('s3'), adultCheck: { state: 'pending', at: 1 } },
      // Scene 4: withheld.
      { promptId: 'p4', status: 'completed', imageUrl: pic('s4'), adultCheck: { state: 'withheld', at: 1 } },
    ],
    adultEnabled: false,
    now: 10,
    id: 'script-s',
  });
  assert.ok('script' in out);
  return out;
}

const sceneId = (index: number) => storyBeatSceneId('script-s', index);

describe('a run on a script taken from a Story', () => {
  it('leaves out every Scene whose Story still didn’t come over, kept or not', () => {
    const { script, scenes } = taken();
    for (const skipKept of [true, false]) {
      const run = runFromScript({ script, scenes, skipKept, now: 20 });
      const include = Object.fromEntries(run.items.map(item => [item.sceneId, item.include]));
      // Not taken, waiting, withheld: never rendered over.
      assert.equal(include[sceneId(1)], false, 'not in the Gallery');
      assert.equal(include[sceneId(2)], false, 'waiting for the check');
      assert.equal(include[sceneId(3)], false, 'withheld');
    }
  });

  it('never steps to one, even when a run lists it (an older run, Queue all)', () => {
    const { script, scenes } = taken();
    const run = runFromScript({ script, scenes, skipKept: false, now: 20 });
    const listed = { ...run, items: run.items.map(item => ({ ...item, include: true })) };
    const steps = new Set<string>();
    let state = listed;
    for (let i = 0; i < 8; i += 1) {
      const step = nextRunStep(state, scenes, 30);
      if (step.kind !== 'scene') break;
      steps.add(step.sceneId);
      state = { ...state, outcomes: { ...(state.outcomes ?? {}), [step.sceneId]: 'landed' } };
    }
    assert.deepEqual([...steps], [sceneId(0)]);
    const handed = {
      ...listed,
      handOff: { sceneIds: scenes.map(scene => scene.id), handed: {} },
    } as typeof listed;
    const first = nextRunStep(handed, scenes, 30);
    assert.ok(first.kind !== 'scene' || first.sceneId === sceneId(0));
  });

  it('a Scene whose Story still is kept is a shot like any other', () => {
    const { scenes } = taken();
    assert.equal(storySceneAwaitsCheck(scenes[0]!), false);
    assert.equal(storySceneAwaitsCheck(scenes[1]!), true);
    // A Scene not made from a Story still is never held back.
    assert.equal(
      storySceneAwaitsCheck({ fromScript: { scriptId: 's', sceneId: 'int-k', shotId: 'int-k-moment' } }),
      false
    );
  });
});
