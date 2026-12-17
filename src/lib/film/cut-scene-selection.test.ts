/**
 * The Cut room's Scene selection, lifted into a pure function (cut-scene-selection.ts) so the
 * "no speech" count reads a cut the way the Cut room does. Parity: on every fixture below the
 * function gives what the hook gave before the lift — the reference here is the hook's code as it
 * was, copied verbatim.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cutSceneSelection } from './cut-scene-selection';
import {
  cutCastChoice,
  cutLooseScenes,
  cutSavedBeforeThisRelease,
  cutScriptsChoice,
} from './cut-scripts';
import { cutAddedSceneList, cutAddedScenesFor, normalizeCutAddedScenes } from './cut-added-scenes';
import { normalizeSavedScenes, sceneCutShots, scriptScenesInOrder, type SavedScene } from '../day/scenes';
import type { SavedScript } from '../day/scene-scripts';
import type { CutToolCache } from './cut-room';
import type { DayShortLink } from '../day/scene-links';

/** The hook's code before the lift (useCutRoom.ts, main 330c19bf), as one function. */
function hookBefore(input: {
  stored: CutToolCache;
  castId: string;
  scripts: SavedScript[];
  scenes: SavedScene[];
  dayShort: DayShortLink | undefined;
}) {
  const { stored: cutSettings, scripts: storedScripts, scenes: savedScenes, dayShort } = input;
  const sceneCastId = input.castId;
  const uniqueScenes = <T extends { id: string }>(scenes: readonly T[]): T[] => {
    const seen = new Set<string>();
    return scenes.filter(scene => (seen.has(scene.id) ? false : (seen.add(scene.id), true)));
  };
  const shortScriptId = dayShort?.castId === sceneCastId ? dayShort.scriptId : undefined;
  const castChoice = cutCastChoice({ stored: cutSettings, castId: sceneCastId, scripts: storedScripts });
  const legacy = castChoice === null && cutSavedBeforeThisRelease(cutSettings);
  const choice =
    castChoice ??
    cutScriptsChoice({
      stored: cutSettings,
      castId: sceneCastId,
      ...(shortScriptId ? { shortScriptId } : {}),
      scripts: storedScripts,
      scenes: savedScenes,
    });
  const pickedScripts = legacy
    ? []
    : choice.scripts.flatMap(id => {
        const script = storedScripts.find(entry => entry.id === id);
        return script ? [script] : [];
      });
  const legacyScenesScriptId = cutSettings.scenesScriptId?.trim() || '';
  const legacyScenesScript = legacy
    ? storedScripts.find(script => script.id === legacyScenesScriptId && script.castId === sceneCastId)
    : undefined;
  const scenesScript = legacy ? legacyScenesScript : pickedScripts.length === 1 ? pickedScripts[0] : undefined;
  const scenesScriptId = scenesScript?.id ?? '';
  const legacyShortInByDay =
    legacy &&
    dayShort?.castId === sceneCastId &&
    (!cutSettings.sources || cutSettings.sources.includes('day'))
      ? dayShort.scriptId
      : '';
  const scenesAddedAll = normalizeCutAddedScenes(cutSettings.scenesAdded);
  const scenesAdded = cutAddedScenesFor(scenesAddedAll, scenesScriptId || undefined);
  const addedSceneIds = new Set(
    !legacy && scenesScript
      ? cutAddedSceneList({
          added: scenesAdded,
          scenes: savedScenes,
          scripts: storedScripts,
          ownScriptId: scenesScript.id,
        }).map(scene => scene.id)
      : []
  );
  const looseList = legacy
    ? []
    : cutLooseScenes({
        scenes: savedScenes,
        castId: sceneCastId,
        scripts: storedScripts,
        choice: castChoice ?? { ...choice, picked: choice.scripts },
      }).filter(scene => !addedSceneIds.has(scene.id));
  const added = scenesScript
    ? cutAddedSceneList({
        added: scenesAdded,
        scenes: savedScenes,
        scripts: storedScripts,
        ownScriptId: scenesScript.id,
      })
    : [];
  const listed = legacy
    ? scenesScript
      ? sceneCutShots([...scriptScenesInOrder(savedScenes, scenesScript), ...added], sceneCastId, 3, true)
      : sceneCutShots(
          legacyShortInByDay
            ? savedScenes.filter(scene => scene.fromScript?.scriptId !== legacyShortInByDay)
            : savedScenes,
          sceneCastId
        )
    : sceneCutShots(
        uniqueScenes([
          ...pickedScripts.flatMap(script => scriptScenesInOrder(savedScenes, script)),
          ...added,
          ...looseList,
        ]),
        sceneCastId,
        3,
        true
      );
  return { legacy, choice, pickedScripts, scenesScript, scenesAddedAll, scenesAdded, addedSceneIds, looseList, listed };
}

// Made-up Cast c1 (and another, c2): scripts S1, S2 (c1) and S3 (c2); Scenes from each, and
// loose ones (no script).
const scene = (id: string, castId: string, createdAt: number, scriptId?: string, shotId?: string) => ({
  id,
  castId,
  name: id,
  slot: { id: 'evening', label: id, location: 'hallway', line: `${id} line.` },
  takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, clipUrl: `/${id}.mp4`, at: 1 }],
  keptTakeId: `${id}-t`,
  createdAt,
  updatedAt: createdAt,
  ...(scriptId ? { fromScript: { scriptId, sceneId: `${scriptId}-scene`, shotId: shotId ?? `${id}-shot` } } : {}),
});
const scenes = normalizeSavedScenes([
  scene('a1', 'c1', 1, 'S1', 'p1'),
  scene('a2', 'c1', 2, 'S1', 'p2'),
  scene('b1', 'c1', 3, 'S2', 'q1'),
  scene('l1', 'c1', 4),
  scene('l2', 'c1', 5),
  scene('x1', 'c2', 6, 'S3', 'r1'),
  // A Scene of a script since deleted: a picked deleted script's shots stay in the film.
  scene('g1', 'c1', 7, 'S-gone', 'z1'),
]);
const script = (id: string, castId: string, updatedAt: number, shots: Array<[string, string]>): SavedScript => ({
  id,
  castId,
  name: id,
  source: '',
  updatedAt,
  shots: shots.map(([shotId, madeSceneId]) => ({ id: shotId, madeSceneId })),
} as unknown as SavedScript);
const scripts = [
  script('S1', 'c1', 10, [
    ['p2', 'a2'],
    ['p1', 'a1'],
  ]),
  script('S2', 'c1', 20, [['q1', 'b1']]),
  script('S3', 'c2', 30, [['r1', 'x1']]),
];
const dayShort = { castId: 'c1', scriptId: 'S2' } as DayShortLink;

const cases: Array<[string, CutToolCache, DayShortLink | undefined]> = [
  ['a new cut (nothing stored)', {}, undefined],
  ['a new cut with Short’s link', {}, dayShort],
  ['the Cast’s own choice: S2 then S1, loose on', { scriptsModel: 2, castScripts: { c1: { scripts: ['S2', 'S1'], loose: true } } }, undefined],
  ['the Cast’s own choice: S1 only, loose off', { scriptsModel: 2, castScripts: { c1: { scripts: ['S1'], loose: false } } }, undefined],
  ['one script with a scene added from S2', { scriptsModel: 2, castScripts: { c1: { scripts: ['S1'], loose: true } }, scenesAdded: [{ scriptId: 'S2', sceneIds: ['b1'], toScriptId: 'S1' }] } as CutToolCache, undefined],
  ['a v4.4.0 cut: every kept Scene', { editedAt: 5, sources: ['scenes'] }, undefined],
  ['a v4.4.0 cut with a Scenes script', { editedAt: 5, sources: ['scenes'], scenesScriptId: 'S1' }, undefined],
  ['a v4.4.0 cut with Short in Short’s source', { editedAt: 5 }, dayShort],
  ['another Cast’s script stored', { editedAt: 5, scenesScriptId: 'S3' }, undefined],
  [
    'a Cast choice naming a script since deleted',
    { scriptsModel: 2, castScripts: { c1: { scripts: ['S1', 'S-gone'], loose: false } } },
    undefined,
  ],
  [
    'two picked scripts with scenes added (ignored: no one script’s cut)',
    {
      scriptsModel: 2,
      castScripts: { c1: { scripts: ['S1', 'S2'], loose: true } },
      scenesAdded: [{ scriptId: 'S2', sceneIds: ['b1'], toScriptId: 'S1' }],
    } as CutToolCache,
    undefined,
  ],
  ['a malformed record', { castScripts: 'nope', scripts: 7, scenesAdded: [{}] } as unknown as CutToolCache, undefined],
];

describe('cutSceneSelection: the Cut room’s Scene selection, unchanged by the lift', () => {
  for (const [name, stored, short] of cases) {
    for (const castId of ['c1', 'c2', '']) {
      it(`${name} (Cast "${castId}")`, () => {
        const before = hookBefore({ stored, castId, scripts, scenes, dayShort: short });
        const now = cutSceneSelection({ stored, castId, scripts, scenes, dayShort: short });
        assert.deepEqual(now.listed, before.listed);
        assert.equal(now.legacy, before.legacy);
        assert.deepEqual(now.choice, before.choice);
        assert.deepEqual(now.pickedScripts.map(s => s.id), before.pickedScripts.map(s => s.id));
        assert.equal(now.scenesScript?.id, before.scenesScript?.id);
        assert.deepEqual(now.scenesAdded, before.scenesAdded);
        assert.deepEqual(now.scenesAddedAll, before.scenesAddedAll);
        assert.deepEqual([...now.addedSceneIds], [...before.addedSceneIds]);
        assert.deepEqual(now.looseList.map(s => s.id), before.looseList.map(s => s.id));
      });
    }
  }

  it('the orders, written out', () => {
    const order = (stored: CutToolCache, short?: DayShortLink) =>
      cutSceneSelection({ stored, castId: 'c1', scripts, scenes, dayShort: short }).listed.map(
        shot => shot.key
      );
    // The Cast's own picks: S2, then S1 in its shot order, then the loose shots.
    assert.deepEqual(
      order({ scriptsModel: 2, castScripts: { c1: { scripts: ['S2', 'S1'], loose: true } } }),
      ['b1', 'a2', 'a1', 'l1', 'l2', 'g1']
    );
    assert.deepEqual(
      order({ scriptsModel: 2, castScripts: { c1: { scripts: ['S1'], loose: false } } }),
      ['a2', 'a1']
    );
    // A picked script since deleted: its Scenes stay in the film (loose off or not).
    assert.deepEqual(
      order({ scriptsModel: 2, castScripts: { c1: { scripts: ['S1', 'S-gone'], loose: false } } }),
      ['a2', 'a1', 'g1']
    );
    // v4.4.0: every kept Scene, oldest first; its Scenes script; Short left to Short's source.
    assert.deepEqual(order({ editedAt: 5, sources: ['scenes'] }), ['a1', 'a2', 'b1', 'l1', 'l2', 'g1']);
    assert.deepEqual(order({ editedAt: 5, sources: ['scenes'], scenesScriptId: 'S1' }), ['a2', 'a1']);
    assert.deepEqual(order({ editedAt: 5 }, dayShort), ['a1', 'a2', 'l1', 'l2', 'g1']);
  });
});
