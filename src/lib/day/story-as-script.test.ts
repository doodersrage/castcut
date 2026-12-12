import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseScript } from '../script/parse';
import type { RoleplayStoryBeat } from '../story/roleplay';
import type { RoleplayToolCache } from '../play/settings';
import { normalizeSavedScenes, sceneCutShots } from './scenes';
import { normalizeSavedScript } from './scene-scripts';
import {
  storyAsScript,
  storyBeatHeading,
  storyBeatKey,
  storyContentMood,
  storyPictureGate,
  type StoryAsScript,
  type StoryGalleryEntry,
} from './story-as-script';

const url = (name: string) => `/api/comfyui/view?filename=${name}.png&type=output`;

function beat(n: number, extra: Partial<RoleplayStoryBeat> = {}): RoleplayStoryBeat {
  return {
    id: `beat-${n}`,
    at: 1000 + n,
    title: `Scene ${n}`,
    blurb: `She waits at a corner table of a rain-lit café, turning her cup. Scene ${n}.`,
    castId: 'cast-a',
    promptId: `p${n}`,
    imageUrl: url(`still-${n}`),
    stillStatus: 'completed',
    ...extra,
  } as RoleplayStoryBeat;
}

const passed = (promptId: string, imageUrl = url(`still-${promptId.slice(1)}`)) =>
  ({ promptId, status: 'completed', imageUrl }) as StoryGalleryEntry;

function take(
  story: Partial<RoleplayToolCache>,
  gallery: StoryGalleryEntry[],
  extra: Partial<Parameters<typeof storyAsScript>[0]> = {}
): StoryAsScript {
  const out = storyAsScript({
    story: { setting: 'a small coastal town', ...story } as RoleplayToolCache,
    castId: 'cast-a',
    leadName: 'Lead',
    title: 'Rain on the Pier',
    gallery,
    adultEnabled: false,
    now: 5000,
    id: 'script-1',
    ...extra,
  });
  assert.ok('script' in out, `refused: ${JSON.stringify(out)}`);
  return out;
}

describe('storyAsScript', () => {
  it('writes each Story scene as a script scene: heading, action, line, reply, narration', () => {
    const story = [
      beat(1, { line: 'You came back.', replyLine: 'I never left.' }),
      beat(2, {
        blurb: 'At dusk she walks along the pier.',
        stillBrief: 'on the wooden pier at sunset, red coat',
        narration: 'She knew he would follow.',
      }),
      beat(3, { blurb: 'Back at home she reads the letter by lamplight at night.' }),
    ];
    const out = take({ story }, [passed('p1'), passed('p2'), passed('p3')]);
    const parsed = parseScript(out.script.source);
    assert.equal(parsed.scenes.length, 3);
    assert.match(out.script.source, /INT\. CORNER TABLE OF A RAIN-LIT CAFÉ - DAY/);
    assert.match(out.script.source, /EXT\. WOODEN PIER - EVENING/);
    assert.match(out.script.source, /LEAD\nYou came back\./);
    assert.match(out.script.source, /MAN\nI never left\./);
    assert.match(out.script.source, /LEAD \(V\.O\.\)\nShe knew he would follow\./);
    // No line and no narration of its own: Story's film says the first sentence; so does this.
    assert.match(out.script.source, /LEAD \(V\.O\.\)\nBack at home she reads the letter/);
    // Who's who, confirmed: the lead is the Cast, the stranger isn't in it.
    assert.deepEqual(out.script.castMap, { LEAD: 'cast-a', MAN: null });
    assert.equal(out.script.mood, 'everyday');
    assert.equal(out.script.castId, 'cast-a');
    assert.deepEqual(out.beatKeys, ['beat-1@1001', 'beat-2@1002', 'beat-3@1003']);
    assert.equal(out.shots.length, 3);
    assert.equal(out.shots[0]!.line, 'You came back.');
    assert.equal(out.shots[1]!.offscreen, true);
    assert.equal(out.scenes[0]!.allowCompanions, true);
    assert.equal(out.scenes[1]!.slot.narration, 'She knew he would follow.');
  });

  it('keeps each Story still as its Scene’s take, by the still’s prompt id, kept by hand', () => {
    const story = [beat(1), beat(2)];
    const before = structuredClone(story);
    const out = take({ story }, [passed('p1'), passed('p2')]);
    for (const [index, scene] of out.scenes.entries()) {
      const id = `p${index + 1}`;
      assert.equal(scene.keptTakeId, id);
      assert.deepEqual(scene.keptBy, { takeId: id, by: 'hand' });
      assert.equal(scene.takes[0]!.promptId, id);
      assert.equal(scene.takes[0]!.imageUrl, url(`still-${index + 1}`));
      // Unknown provenance: never marked stale by Script's rules.
      assert.equal(scene.takes[0]!.madeFrom, undefined);
      assert.equal(scene.fromScript?.scriptId, 'script-1');
      assert.equal(out.shots[index]!.madeSceneId, scene.id);
      assert.equal(out.sceneOfBeat[storyBeatKey(story[index]!)], scene.id);
    }
    // The Story is left as it is.
    assert.deepEqual(story, before);
  });

  it('holds a take the Gallery says is at the adult check, though the Story card has no hold', () => {
    const story = [beat(1)];
    const out = take({ story }, [
      { promptId: 'p1', status: 'completed', imageUrl: url('still-1'), adultCheck: { state: 'pending', at: 1 } },
    ]);
    const scene = out.scenes[0]!;
    assert.equal(scene.keptTakeId, undefined);
    assert.equal(scene.keptBy, undefined);
    assert.deepEqual(scene.takes, []);
    assert.deepEqual(scene.checkingTakeIds, ['p1']);
    assert.equal(out.held, 1);
  });

  it('reads a legacy unchecked mark as held, and leaves out a withheld or unknown picture', () => {
    const story = [beat(1), beat(2), beat(3)];
    const out = take({ story }, [
      { ...passed('p1'), adultCheck: { state: 'unchecked', at: 1 } },
      { ...passed('p2'), adultCheck: { state: 'withheld', at: 1 } },
    ]);
    assert.deepEqual(out.scenes[0]!.checkingTakeIds, ['p1']);
    assert.deepEqual(out.scenes[1]!.takes, []);
    assert.equal(out.scenes[1]!.checkingTakeIds, undefined);
    assert.deepEqual(out.scenes[2]!.takes, []);
    assert.deepEqual(
      out.notCarried.map(entry => [entry.title, entry.what, entry.why]),
      [
        ['Scene 2', 'still', 'withheld'],
        ['Scene 3', 'still', 'not in the Gallery'],
      ]
    );
    // Each still a shot with no take yet: a run renders it.
    assert.equal(out.shots.length, 3);
  });

  it('carries the clip when its own Gallery entry is clear, and not when it is held', () => {
    const clip = { clipStatus: 'completed', clipUrl: url('clip-x').replace('.png', '.mp4') } as const;
    const story = [beat(1, { ...clip, clipPromptId: 'c1' }), beat(2, { ...clip, clipPromptId: 'c2' })];
    const out = take({ story }, [
      passed('p1'),
      passed('p2'),
      { promptId: 'c1', status: 'completed' },
      { promptId: 'c2', status: 'completed', adultCheck: { state: 'pending', at: 1 } },
    ]);
    assert.equal(out.scenes[0]!.takes[0]!.clipPromptId, 'c1');
    assert.equal(out.scenes[0]!.takes[0]!.clipUrl, clip.clipUrl);
    assert.equal(out.scenes[1]!.takes[0]!.clipUrl, undefined);
    assert.equal(out.scenes[1]!.keptTakeId, 'p2');
    assert.deepEqual(out.notCarried, [
      { beatKey: 'beat-2@1002', title: 'Scene 2', what: 'clip', why: 'at the adult check' },
    ]);
    // Cut plays the clip by its prompt id: the same Gallery entry Story's film used.
    const shots = sceneCutShots(out.scenes, 'cast-a', 3, true);
    assert.equal(shots[0]!.entryId, 'c1');
  });

  it('brings the scene’s other finished takes, unkept, each by its own mark', () => {
    const story = [
      beat(1, {
        stillTakes: [
          { promptId: 'p0', imageUrl: url('still-0'), stillStatus: 'completed' },
          { promptId: 'p1', imageUrl: url('still-1'), stillStatus: 'completed' },
          { promptId: 'pw', imageUrl: url('still-w'), stillStatus: 'completed' },
        ],
        stillTakeIndex: 1,
      }),
    ];
    const out = take({ story }, [
      passed('p0', url('still-0')),
      passed('p1'),
      { ...passed('pw', url('still-w')), adultCheck: { state: 'withheld', at: 1 } },
    ]);
    const scene = out.scenes[0]!;
    assert.equal(scene.keptTakeId, 'p1');
    assert.deepEqual(scene.takes.map(entry => entry.id).sort(), ['p0', 'p1']);
    assert.deepEqual(out.notCarried, [
      { beatKey: 'beat-1@1001', title: 'Scene 1', what: 'still', why: 'withheld' },
    ]);
  });

  it('makes each close-up a shot of its own, with its own Scene', () => {
    const story = [
      beat(1, {
        angles: [
          { kind: 'face', imageUrl: url('face-1'), for: url('still-1') },
          { kind: 'detail', imageUrl: url('detail-1'), for: url('still-1') },
          // A close-up of an older still: not this one's.
          { kind: 'face', imageUrl: url('face-old'), for: url('still-old') },
        ],
      }),
    ];
    const out = take({ story }, [
      passed('p1'),
      { promptId: 'a-face', status: 'completed', imageUrl: url('face-1') },
      { promptId: 'a-detail', status: 'completed', imageUrl: url('detail-1') },
    ]);
    assert.deepEqual(
      out.shots.map(shot => [shot.purpose, shot.madeSceneId]),
      [
        ['action', 'scene-script-1-1'],
        ['insert', 'scene-script-1-1-face'],
        ['insert', 'scene-script-1-1-detail'],
      ]
    );
    // Cut's three Story keys each have a target of their own (no collision).
    assert.deepEqual(out.sceneOfBeat, {
      'beat-1@1001': 'scene-script-1-1',
      'beat-1@1001#face': 'scene-script-1-1-face',
      'beat-1@1001#detail': 'scene-script-1-1-detail',
    });
    assert.equal(out.scenes[1]!.keptTakeId, 'a-face');
    assert.equal(out.scenes[2]!.keptTakeId, 'a-detail');
  });

  it('reads a mark from the picture a clip was made from, not only its own', () => {
    const clip = { clipStatus: 'completed', clipUrl: '/api/comfyui/view?filename=c.mp4' } as const;
    const story = [beat(1, { ...clip, clipPromptId: 'c1' })];
    const gallery: StoryGalleryEntry[] = [
      { ...passed('p1'), id: 'g-p1' },
      { id: 'g-src', promptId: 'src', status: 'completed', adultCheck: { state: 'pending', at: 1 } },
      // No mark of its own (made before 2026-12-06), from a source still at the check.
      { id: 'g-c1', promptId: 'c1', status: 'completed', parentGalleryEntryId: 'g-src' },
    ];
    const out = take({ story }, gallery);
    assert.equal(out.scenes[0]!.keptTakeId, 'p1');
    assert.equal(out.scenes[0]!.takes[0]!.clipUrl, undefined);
    assert.deepEqual(out.notCarried, [
      { beatKey: 'beat-1@1001', title: 'Scene 1', what: 'clip', why: 'at the adult check' },
    ]);
  });

  it('leaves out the close-ups of a still it did not take', () => {
    const story = [
      beat(1, { angles: [{ kind: 'face', imageUrl: url('face-1'), for: url('still-1') }] }),
    ];
    const out = take({ story }, [
      { ...passed('p1'), adultCheck: { state: 'withheld', at: 1 } },
      { promptId: 'a-face', status: 'completed', imageUrl: url('face-1') },
    ]);
    assert.equal(out.scenes.length, 1);
    assert.deepEqual(out.notCarried, [
      { beatKey: 'beat-1@1001', title: 'Scene 1', what: 'still', why: 'withheld' },
      { beatKey: 'beat-1@1001', title: 'Scene 1', what: 'face close-up', why: 'its still was not taken' },
    ]);
  });

  it('says so when the close-ups were made from another take than the one kept', () => {
    const story = [
      beat(1, {
        stillTakes: [
          { promptId: 'p1', imageUrl: url('still-1'), stillStatus: 'completed' },
          { promptId: 'p9', imageUrl: url('still-9'), stillStatus: 'completed' },
        ],
        stillTakeIndex: 0,
        angles: [{ kind: 'detail', imageUrl: url('detail-9'), for: url('still-9') }],
      }),
    ];
    const out = take({ story }, [
      passed('p1'),
      passed('p9', url('still-9')),
      { promptId: 'a-d', status: 'completed', imageUrl: url('detail-9') },
    ]);
    assert.equal(out.scenes[0]!.keptTakeId, 'p1');
    assert.equal(out.scenes.length, 1);
    assert.deepEqual(out.notCarried, [
      { beatKey: 'beat-1@1001', title: 'Scene 1', what: 'detail close-up', why: 'made from another take' },
    ]);
  });

  it('carries at most two held takes a scene, and says the rest', () => {
    const pending = (id: string) =>
      ({ ...passed(id, url(id)), adultCheck: { state: 'pending', at: 1 } }) as StoryGalleryEntry;
    const story = [
      beat(1, {
        promptId: 'h1',
        imageUrl: url('h1'),
        stillTakes: ['h0', 'h1', 'h2'].map(id => ({
          promptId: id,
          imageUrl: url(id),
          stillStatus: 'completed' as const,
        })),
        stillTakeIndex: 1,
      }),
    ];
    const out = take({ story }, ['h0', 'h1', 'h2'].map(pending));
    // The shown still first.
    assert.deepEqual(out.scenes[0]!.checkingTakeIds, ['h1', 'h0']);
    assert.equal(out.held, 2);
    assert.deepEqual(out.notCarried, [
      { beatKey: 'beat-1@1001', title: 'Scene 1', what: 'still', why: 'at the adult check' },
    ]);
  });

  it('lets nothing held reach a cut: the kept still plays, its held clip and take do not', () => {
    const story = [
      beat(1, {
        clipStatus: 'completed',
        clipUrl: '/api/comfyui/view?filename=c1.mp4',
        clipPromptId: 'c1',
        stillTakes: [
          { promptId: 'p1', imageUrl: url('still-1'), stillStatus: 'completed' },
          { promptId: 'ph', imageUrl: url('still-h'), stillStatus: 'completed' },
        ],
        stillTakeIndex: 0,
      }),
    ];
    const out = take({ story }, [
      passed('p1'),
      { ...passed('ph', url('still-h')), adultCheck: { state: 'pending', at: 1 } },
      { promptId: 'c1', status: 'completed', adultCheck: { state: 'pending', at: 1 } },
    ]);
    const shots = sceneCutShots(out.scenes, 'cast-a', 3, true);
    assert.equal(shots.length, 1);
    assert.equal(shots[0]!.url, url('still-1'));
    const ids = JSON.stringify(shots);
    assert.ok(!ids.includes('c1') && !ids.includes('ph'));
    assert.deepEqual(out.scenes[0]!.checkingTakeIds, ['ph']);
  });

  it('keeps the take’s id as the Gallery entry’s when it was found by its picture', () => {
    const story = [beat(1, { promptId: 'p-old' })];
    const out = take({ story }, [{ promptId: 'p-new', status: 'completed', imageUrl: url('still-1') }]);
    assert.equal(out.scenes[0]!.keptTakeId, 'p-new');
    assert.equal(out.scenes[0]!.takes[0]!.promptId, 'p-new');
  });

  it('keeps a blank Story scene, so it is never counted as new later', () => {
    const story = [beat(1), beat(2, { title: '', blurb: '' })];
    const out = take({ story }, [passed('p1'), passed('p2')]);
    assert.deepEqual(out.beatKeys, ['beat-1@1001', 'beat-2@1002']);
    assert.equal(out.scenes[1]!.name, 'Scene 2');
  });

  it('says what it could not store, and keeps the scene', () => {
    const story = [beat(1, { imageUrl: 'data:image/png;base64,AAAA' })];
    const out = take({ story }, [passed('p1', 'data:image/png;base64,AAAA')]);
    assert.deepEqual(out.scenes[0]!.takes, []);
    assert.deepEqual(out.notCarried, [
      { beatKey: 'beat-1@1001', title: 'Scene 1', what: 'still', why: 'not stored' },
    ]);
  });

  it('waits while a still or clip is rendering', () => {
    const out = storyAsScript({
      story: { story: [beat(1), beat(2, { clipStatus: 'running' })] },
      castId: 'cast-a',
      leadName: 'Lead',
      title: 'T',
      gallery: [],
      adultEnabled: false,
    });
    assert.deepEqual(out, { refused: 'rendering', titles: ['Scene 2'] });
  });

  it('follows the adult setting: refused when off, Intimate when on', () => {
    const story = [beat(1)];
    const off = storyAsScript({
      story: { story, content: 'explicit' },
      castId: 'cast-a',
      leadName: 'Lead',
      title: 'T',
      gallery: [passed('p1')],
      adultEnabled: false,
    });
    assert.deepEqual(off, { refused: 'adult-off' });
    const on = take({ story, content: 'raunchy', intimateMix: 'duo' }, [passed('p1')], {
      adultEnabled: true,
    });
    assert.equal(on.script.mood, 'intimate');
    assert.equal(on.scenes[0]!.dayMood, 'intimate');
    assert.equal(on.scenes[0]!.intimatePlayful, true);
    assert.equal(on.scenes[0]!.intimateMix, 'duo');
    assert.equal(on.fromStory.content, 'raunchy');
  });

  it('refuses an empty story or no Cast', () => {
    const base = { leadName: 'Lead', title: 'T', gallery: [], adultEnabled: false };
    assert.deepEqual(storyAsScript({ ...base, story: { story: [] }, castId: 'cast-a' }), {
      refused: 'empty',
    });
    assert.deepEqual(storyAsScript({ ...base, story: { story: [beat(1)] }, castId: ' ' }), {
      refused: 'no-cast',
    });
  });

  it('carries the outfit, the kit and the tone', () => {
    const out = take(
      {
        story: [beat(1)],
        wardrobeId: 'kit-raincoat',
        footwear: 'ankle boots',
        tone: 'noir',
        activeSessionId: 'roleplay-1',
      },
      [passed('p1')]
    );
    assert.equal(out.scenes[0]!.slot.wardrobeId, 'kit-raincoat');
    assert.equal(out.scenes[0]!.outfit?.footwear, 'ankle boots');
    assert.deepEqual(out.fromStory, {
      sessionId: 'roleplay-1',
      title: 'Rain on the Pier',
      tone: 'noir',
      content: 'pg13',
    });
  });

  it('survives the stored shapes’ own normalisers', () => {
    const out = take(
      { story: [beat(1, { line: 'Hi.' }), beat(2)] },
      [{ ...passed('p1'), adultCheck: { state: 'pending', at: 1 } }, passed('p2')]
    );
    const scenes = normalizeSavedScenes(out.scenes, 9000);
    assert.deepEqual(scenes.find(scene => scene.id === 'scene-script-1-1')?.checkingTakeIds, ['p1']);
    const kept = scenes.find(scene => scene.id === 'scene-script-1-2');
    assert.equal(kept?.keptTakeId, 'p2');
    assert.deepEqual(kept?.keptBy, { takeId: 'p2', by: 'hand' });
    const script = normalizeSavedScript(out.script, 9000);
    assert.deepEqual(script?.castMap, out.script.castMap);
    assert.equal(script?.shots?.length, 2);
    assert.equal(script?.mood, 'everyday');
  });
});

describe('storyBeatHeading', () => {
  it('reads the place from the still’s words, else the story’s setting', () => {
    assert.equal(
      storyBeatHeading({ stillBrief: 'inside a dim jazz bar, neon on the wet glass', blurb: 'x' }),
      'INT. DIM JAZZ BAR - NIGHT'
    );
    assert.equal(
      storyBeatHeading({ blurb: 'She laughs.' }, 'sunlit garden behind the cottage'),
      'EXT. SUNLIT GARDEN BEHIND THE COTTAGE - DAY'
    );
    assert.equal(storyBeatHeading({ blurb: 'She laughs.' }), 'INT. HOME - DAY');
    // Inside or out by the place used, not the story's setting.
    assert.equal(
      storyBeatHeading({ blurb: 'She orders at the counter of a quiet café.' }, 'beach house'),
      'INT. COUNTER OF A QUIET CAFÉ - DAY'
    );
  });
});

describe('storyContentMood and storyPictureGate', () => {
  it('maps each rating to a mood', () => {
    assert.deepEqual(storyContentMood('clean'), { mood: 'everyday' });
    assert.deepEqual(storyContentMood('pg13'), { mood: 'everyday' });
    assert.deepEqual(storyContentMood('suggestive'), { mood: 'suggestive' });
    assert.deepEqual(storyContentMood('sultry'), { mood: 'intimate' });
    assert.deepEqual(storyContentMood('explicit'), { mood: 'intimate' });
    assert.deepEqual(storyContentMood('raunchy'), { mood: 'intimate', intimatePlayful: true });
  });

  it('reads the Gallery entry by prompt id, else by picture', () => {
    const gallery: StoryGalleryEntry[] = [
      { promptId: 'a', status: 'completed', imageUrl: 'u-a' },
      { promptId: 'b', status: 'running' },
      { promptId: 'c', status: 'error' },
      { promptId: 'd', status: 'completed', imageUrl: 'u-d', adultCheck: { state: 'passed', at: 1 } },
    ];
    assert.deepEqual(storyPictureGate(gallery, { promptId: 'a' }), { gate: 'clear', promptId: 'a' });
    // Found by its picture: the take gets the entry's own prompt id, not the one asked for.
    assert.deepEqual(storyPictureGate(gallery, { promptId: 'old', url: 'u-d' }), {
      gate: 'clear',
      promptId: 'd',
    });
    assert.equal(storyPictureGate(gallery, { promptId: 'b' }).gate, 'held');
    assert.equal(storyPictureGate(gallery, { promptId: 'c' }).gate, 'missing');
    assert.equal(storyPictureGate(gallery, { promptId: 'zz' }).gate, 'missing');
  });
});
