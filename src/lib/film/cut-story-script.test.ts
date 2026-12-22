import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RoleplayStoryBeat } from '../story/roleplay';
import type { RoleplayToolCache } from '../play/settings';
import { sceneCutShots, type SavedScene } from '../day/scenes';
import { storyAsScript, storyBeatSceneId, type StoryAsScript } from '../day/story-as-script';
import type { SavedScript } from '../day/scene-scripts';
import { cutRoomShots, cutRoomSourceShots, type CutSource, type CutToolCache } from './cut-room';
import { cutSceneSelection } from './cut-scene-selection';
import { cutPlayedSceneIds, storyShotsPlayedAsScenes } from './cut-scripts';

// A Story taken to Script, in a cut (Story brief item 1; the owner's answer B, 2026-12-11): each
// picture plays once, and "a kept shot never leaves a film unless I remove it".

const pic = (name: string) => `/api/comfyui/view?filename=${name}.png`;

function beat(n: number, extra: Partial<RoleplayStoryBeat> = {}): RoleplayStoryBeat {
  return {
    id: `b${n}`,
    at: n,
    title: `Scene ${n}`,
    blurb: `She waits at a café table. Scene ${n}.`,
    castId: 'cast-a',
    promptId: `p${n}`,
    imageUrl: pic(`s${n}`),
    stillStatus: 'completed',
    ...extra,
  } as RoleplayStoryBeat;
}

const faceOf1 = { kind: 'face' as const, imageUrl: pic('face1'), for: pic('s1') };

function take(story: RoleplayStoryBeat[], missing: string[] = []): StoryAsScript {
  const gallery = [
    ...story
      .filter(entry => !missing.includes(entry.promptId!))
      .map(entry => ({ promptId: entry.promptId, status: 'completed', imageUrl: entry.imageUrl })),
    { promptId: 'a-face1', status: 'completed', imageUrl: pic('face1') },
  ];
  const out = storyAsScript({
    story: { story } as RoleplayToolCache,
    castId: 'cast-a',
    leadName: 'Lead',
    title: 'T',
    gallery,
    adultEnabled: false,
    now: 10,
    id: 'script-s',
  });
  assert.ok('script' in out);
  return out;
}

/**
 * The film's pictures in order, as useCutRoom builds them: Scripts and shots (the picked
 * script's kept Scenes, then loose ones) and Story, its shots the cut plays as Scenes left out.
 */
function film(input: {
  reel: RoleplayStoryBeat[];
  taken: StoryAsScript;
  scenes: SavedScene[];
  scripts: Array<{ id: string; castId: string; updatedAt: number }>;
  picked: string[];
  loose: boolean;
  sources?: CutSource[];
}): string[] {
  const sources = input.sources ?? ['scenes', 'story'];
  // The cut's own reading (cutSceneSelection), as useCutRoom plays it.
  const selection = cutSceneSelection({
    stored: {
      castScripts: { 'cast-a': { scripts: input.picked, loose: input.loose } },
      sources,
    } as CutToolCache,
    castId: 'cast-a',
    scripts: input.scripts as unknown as SavedScript[],
    scenes: input.scenes,
    dayShort: null,
  });
  const played = cutPlayedSceneIds({
    listed: selection.listed,
    scenesOn: sources.includes('scenes'),
  });
  const asScenes = storyShotsPlayedAsScenes({
    link: { scriptId: input.taken.script.id, beats: input.taken.beatKeys },
    played,
  });
  const own = cutRoomSourceShots({ story: input.reel });
  const story = own.story.filter(shot => !asScenes.has(shot.key));
  const sceneShots = sceneCutShots(
    input.scenes.filter(scene => played.has(scene.id)),
    'cast-a',
    3,
    true
  ).map(shot => ({ ...shot, key: `scenes:${shot.key}` }));
  return cutRoomShots(
    { day: [], story, scenes: sceneShots, script: [] },
    sources,
    [],
    asScenes.size > 0
  ).map(shot => shot.url);
}

const everyPicture = [pic('s1'), pic('face1'), pic('s2'), pic('s3')];

describe('a Story taken to Script plays once in a cut, and nothing leaves', () => {
  const reel = [beat(1, { angles: [faceOf1] }), beat(2), beat(3)];
  const taken = take(reel);
  const script = { id: 'script-s', castId: 'cast-a', updatedAt: 1 };

  it('its script picked: each picture once, as its Scene, in the script’s order', () => {
    const urls = film({ reel, taken, scenes: taken.scenes, scripts: [script], picked: ['script-s'], loose: true });
    assert.deepEqual(urls, everyPicture);
  });

  it('scenes played since play as Story, after the script', () => {
    const more = [...reel, beat(4)];
    const urls = film({ reel: more, taken, scenes: taken.scenes, scripts: [script], picked: ['script-s'], loose: true });
    assert.deepEqual(urls, [...everyPicture, pic('s4')]);
  });

  it('its script not picked: the Story plays as it always did', () => {
    const urls = film({ reel, taken, scenes: taken.scenes, scripts: [script], picked: [], loose: false });
    assert.deepEqual(urls, everyPicture);
  });

  it('Scripts and shots off: the Story plays as it always did', () => {
    const urls = film({
      reel,
      taken,
      scenes: taken.scenes,
      scripts: [script],
      picked: ['script-s'],
      loose: true,
      sources: ['story'],
    });
    assert.deepEqual(urls, everyPicture);
  });

  it('a scene whose still was not taken plays on as Story (never dropped)', () => {
    const partly = take(reel, ['p2']);
    assert.equal(partly.scenes.find(scene => scene.id === storyBeatSceneId('script-s', 1))?.keptTakeId, undefined);
    const urls = film({ reel, taken: partly, scenes: partly.scenes, scripts: [script], picked: ['script-s'], loose: true });
    assert.deepEqual([...urls].sort(), [...everyPicture].sort());
    assert.equal(urls.length, 4);
    // Its Story shot follows the script.
    assert.equal(urls.at(-1), pic('s2'));
  });

  it('a kept take let go on Shot: that scene plays as Story again', () => {
    const scenes = taken.scenes.map(scene =>
      scene.id === storyBeatSceneId('script-s', 2) ? { ...scene, keptTakeId: undefined } : scene
    );
    const urls = film({ reel, taken, scenes, scripts: [script], picked: ['script-s'], loose: true });
    assert.deepEqual([...urls].sort(), [...everyPicture].sort());
    assert.equal(urls.length, 4);
  });

  it('its script deleted, loose shots on: its Scenes play loose, the Story’s copies don’t', () => {
    const urls = film({ reel, taken, scenes: taken.scenes, scripts: [], picked: [], loose: true });
    assert.deepEqual(urls, everyPicture);
  });

  it('its script deleted, loose shots off: the Story plays as it did', () => {
    const urls = film({ reel, taken, scenes: taken.scenes, scripts: [], picked: [], loose: false });
    assert.deepEqual(urls, everyPicture);
  });

  it('a scene dropped from the Story reel (the 12-scene cap) still plays, as its Scene', () => {
    const urls = film({ reel: reel.slice(1), taken, scenes: taken.scenes, scripts: [script], picked: ['script-s'], loose: true });
    assert.deepEqual(urls, everyPicture);
  });
});

describe('storyShotsPlayedAsScenes', () => {
  it('maps each Story shot whose Scene plays, close-ups to their own', () => {
    const map = storyShotsPlayedAsScenes({
      link: { scriptId: 's', beats: ['b1@1', 'b2@2'] },
      played: new Set(['scene-s-1', 'scene-s-1-face']),
    });
    assert.deepEqual([...map], [
      ['story:b1@1', 'scenes:scene-s-1'],
      ['story:b1@1#face', 'scenes:scene-s-1-face'],
    ]);
    assert.equal(storyShotsPlayedAsScenes({ link: undefined, played: new Set(['scene-s-1']) }).size, 0);
  });
});
