import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filmTreeScriptOf, filmTreeShotOf } from './gallery-film-source';
import { normalizeSavedScenes } from './scenes';

describe('gallery film source', () => {
  it('reads a script into its scenes and counts planned shots not made yet', () => {
    const script = {
      id: 's1',
      castId: 'c1',
      name: 'Pilot',
      source: 'INT. KITCHEN - MORNING\n\nShe pours coffee.\n\nEXT. STREET - DAY\n\nShe walks.',
      shots: [
        { id: 'p1', sceneId: 'int-kitchen-morning-1', madeSceneId: 'x' },
        { id: 'p2', sceneId: 'int-kitchen-morning-1' },
      ],
      createdAt: 1,
      updatedAt: 1,
    } as never;
    const tree = filmTreeScriptOf(script);
    assert.equal(tree.scenes.length, 2);
    assert.deepEqual(tree.plannedShotIds, ['p1', 'p2']);
    assert.equal(Object.values(tree.notMade ?? {}).reduce((a, b) => a + b, 0), 1);
  });

  it('reads a Shot with its script link and takes', () => {
    const [scene] = normalizeSavedScenes([
      {
        id: 'sc1',
        castId: 'c1',
        name: 'Shot 1',
        slot: {},
        takes: [{ id: 't1', imageUrl: '/a.png', clipUrl: '/c.mp4', clipPromptId: 'cp', at: 1 }],
        keptTakeId: 't1',
        fromScript: { scriptId: 's1', sceneId: 'a', shotId: 'p1' },
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    assert.ok(scene, 'the Shot normalised');
    const shot = filmTreeShotOf(scene);
    assert.partialDeepStrictEqual(shot, { scriptId: 's1', scriptSceneId: 'a', plannedShotId: 'p1', keptTakeId: 't1' });
    assert.equal(shot.takes[0].clipPromptId, 'cp');
  });
});
