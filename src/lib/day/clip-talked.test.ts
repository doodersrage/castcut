/**
 * A shot with no line whose clip talked on every try (the user's decision, 2026-12-08): the clip
 * set aside on its take (the still shown), as stored — old saves, malformed ones — and the two
 * clicks on To check: use the clip anyway (Cut then trims or quiets it), make another.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keptCopyRenderJob } from '../clip/render-job';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { keptClipNeeded } from './continuous-take';
import {
  clipAnywayRun,
  makeAnotherClipRun,
  sceneClipTalked,
  withRunTalkedOff,
} from './clip-talked';
import { nextRunStep, normalizeSceneRun, type SceneRun } from './scene-run';
import {
  normalizeSavedScenes,
  recordSceneFromWorking,
  sceneCutShots,
  scenesTalkingClips,
  takeAsStill,
  takeClipRejected,
  withRejectedClipDropped,
  withRejectedClipUsed,
  withTakeClipRejected,
  type SavedScene,
} from './scenes';
import { quietTalkingClips } from '../film/cut-plan';

const scene = (take: Record<string, unknown>, id = 's1'): SavedScene =>
  normalizeSavedScenes([
    {
      id,
      castId: 'c',
      name: 'Window',
      slot: { id: 'morning', label: 'Morning' },
      takes: [{ id: 't1', promptId: 't1', imageUrl: '/t1.png', at: 1, ...take }],
      keptTakeId: 't1',
      createdAt: 1,
      updatedAt: 1,
    },
  ])[0]!;

const withClip = () => scene({ clipUrl: '/c1.mp4', clipPromptId: 'c1', clipLine: 'abc12345' });
const talked = { clipUrl: '/c1.mp4', clipPromptId: 'c1', reason: 'talked' as const, talksAtSec: 2 };

describe('a clip set aside for talking on every try, as stored', () => {
  it('a take saved before it has none; a clip kept then stays its clip', () => {
    const old = withClip();
    assert.equal(old.takes[0]!.rejectedClip, undefined);
    assert.equal(old.takes[0]!.clipUrl, '/c1.mp4');
    assert.equal(takeClipRejected(old.takes[0]), null);
  });

  it('a good one is kept; malformed ones (no clip, an unknown reason, not an object) are dropped', () => {
    const good = scene({
      rejectedClip: { clipUrl: '/c1.mp4', clipPromptId: ' c1 ', reason: 'talked', talksAtSec: 1.23456, at: 9 },
    }).takes[0]!;
    assert.deepEqual(good.rejectedClip, {
      clipUrl: '/c1.mp4',
      clipPromptId: 'c1',
      reason: 'talked',
      talksAtSec: 1.235,
      at: 9,
    });
    assert.equal(takeClipRejected(good), 'talked');
    for (const bad of [
      { reason: 'talked' },
      { clipUrl: '/c1.mp4', reason: 'other' },
      { clipUrl: '/c1.mp4' },
      'nope',
      7,
    ]) {
      assert.equal(scene({ rejectedClip: bad }).takes[0]!.rejectedClip, undefined, JSON.stringify(bad));
    }
    // A bad talksAtSec is left out, the rest kept.
    const noAt = scene({ rejectedClip: { clipUrl: '/c1.mp4', reason: 'talked', talksAtSec: -1 } });
    assert.equal(noAt.takes[0]!.rejectedClip?.talksAtSec, undefined);
  });

  it('only without a clip: a take with a clip drops it; clipTalks only with a clip', () => {
    const both = scene({
      clipUrl: '/c2.mp4',
      rejectedClip: { clipUrl: '/c1.mp4', reason: 'talked' },
      clipTalks: { atSec: 1 },
    }).takes[0]!;
    assert.equal(both.rejectedClip, undefined);
    assert.deepEqual(both.clipTalks, { atSec: 1 });
    assert.equal(scene({ clipTalks: { atSec: 1 } }).takes[0]!.clipTalks, undefined);
    assert.deepEqual(scene({ clipUrl: '/c.mp4', clipTalks: { atSec: 'x' } }).takes[0]!.clipTalks, {});
  });
});

describe('setting a talking clip aside, and the two clicks', () => {
  it('set aside: the clip off the take (the still shown), kept with why; not animated again on its own', () => {
    const before = withClip();
    const after = withTakeClipRejected(before, 't1', talked, 50);
    const take = after.takes[0]!;
    assert.equal(take.clipUrl, undefined);
    assert.equal(take.clipPromptId, undefined);
    assert.deepEqual(take.rejectedClip, {
      clipUrl: '/c1.mp4',
      clipPromptId: 'c1',
      clipLine: 'abc12345',
      reason: 'talked',
      talksAtSec: 2,
      at: 50,
    });
    assert.ok(sceneClipTalked(after));
    // Saved and read back the same.
    assert.deepEqual(normalizeSavedScenes([after])[0]!.takes[0], take);
    // The film shows the still.
    assert.equal(sceneCutShots([after], 'c')[0]!.kind, 'still');
    // A run never animates it again on its own; Animate the kept takes leaves it.
    assert.equal(keptClipNeeded(after, [after]), false);
    // Only the clip that was heard: a take whose clip changed since is left alone.
    assert.equal(withTakeClipRejected(before, 't1', { ...talked, clipUrl: '/other.mp4' }), before);
    assert.equal(withTakeClipRejected(before, 'nope', talked), before);
  });

  it('the clip still on the card does not come back as the take’s clip; another clip landing clears it', () => {
    const aside = withTakeClipRejected(withClip(), 't1', talked, 50);
    const card = (clipUrl: string, clipPromptId: string) => ({
      stills: [
        {
          slotId: 'morning',
          promptId: 't1',
          imageUrl: '/t1.png',
          status: 'completed',
          clipUrl,
          clipPromptId,
          clipStatus: 'completed',
        },
      ],
    });
    const same = recordSceneFromWorking(aside, card('/c1.mp4', 'c1') as never, 60, { shot: false });
    assert.equal(same.takes[0]!.clipUrl, undefined);
    assert.ok(same.takes[0]!.rejectedClip);
    const fresh = recordSceneFromWorking(aside, card('/c2.mp4', 'c2') as never, 60, { shot: false });
    assert.equal(fresh.takes[0]!.clipUrl, '/c2.mp4');
    assert.equal(fresh.takes[0]!.rejectedClip, undefined);
  });

  it('use the clip anyway: back as its clip, marked talking — Cut ends it before it talks', () => {
    const aside = withTakeClipRejected(withClip(), 't1', talked, 50);
    const used = withRejectedClipUsed(aside, 't1');
    const take = used.takes[0]!;
    assert.equal(take.clipUrl, '/c1.mp4');
    assert.equal(take.clipPromptId, 'c1');
    assert.equal(take.clipLine, 'abc12345');
    assert.equal(take.rejectedClip, undefined);
    assert.deepEqual(take.clipTalks, { atSec: 2 });
    assert.equal(sceneClipTalked(used), false);
    assert.deepEqual(normalizeSavedScenes([used])[0]!.takes[0], take);
    // Cut: by the clip's id, as a server run's clip has no Gallery entry on the page.
    const talks = scenesTalkingClips([used]);
    assert.deepEqual([...talks], [['c1', 2]]);
    const shots = quietTalkingClips(sceneCutShots([used], 'c'), id => ({
      talks: talks.has(id),
      atSec: talks.get(id),
    }));
    assert.equal(shots[0]!.kind, 'clip');
    assert.equal(shots[0]!.trimEndSec, 1.9);
    // Not heard where: played quiet.
    const quiet = withRejectedClipUsed(
      withTakeClipRejected(withClip(), 't1', { ...talked, talksAtSec: undefined }, 50),
      't1'
    );
    const quietShots = quietTalkingClips(sceneCutShots([quiet], 'c'), id => ({
      talks: scenesTalkingClips([quiet]).has(id),
    }));
    assert.equal(quietShots[0]!.volume, 0);
    // Nothing set aside: the same Scene.
    const plain = withClip();
    assert.equal(withRejectedClipUsed(plain, 't1'), plain);
  });

  it('use the clip anyway, a kept copy: it comes back with the job that rendered it (#383)', () => {
    // A voiced copy: its id names the copy, clipRenderPromptId the render.
    const voiced = scene({ clipUrl: '/v.mp4', clipPromptId: 'voice-v', clipRenderPromptId: 'wan-job' });
    const aside = normalizeSavedScenes([
      withTakeClipRejected(voiced, 't1', { ...talked, clipUrl: '/v.mp4', clipPromptId: 'voice-v' }, 50),
    ])[0]!;
    const file = (filename: string) => [{ filename, subfolder: '', type: 'output' }];
    const gallery = [
      { id: 'w', promptId: 'wan-job', derivedKind: 'i2v', images: file('w.webp') },
      {
        id: 'v',
        promptId: 'voice-v',
        derivedKind: 'voice',
        parentGalleryEntryId: 'w',
        images: file('v.mp4'),
      },
    ] as ComfyGalleryEntry[];
    const used = withRejectedClipUsed(aside, 't1', id => keptCopyRenderJob(id, gallery));
    const take = used.takes[0]!;
    assert.equal(take.clipPromptId, 'voice-v');
    // Make it 30 s asks ComfyUI for this job's graph (clipRenderPromptId, else clipPromptId).
    assert.equal(take.clipRenderPromptId, 'wan-job');
    assert.deepEqual(normalizeSavedScenes([used])[0]!.takes[0], take);
    assert.equal(takeAsStill('morning', take).clipRenderPromptId, 'wan-job');
    // Not in the Gallery any more: as before, no job named.
    const gone = withRejectedClipUsed(aside, 't1', id => keptCopyRenderJob(id, []));
    assert.equal(gone.takes[0]!.clipRenderPromptId, undefined);
    assert.equal(gone.takes[0]!.clipUrl, '/v.mp4');
  });

  it('make another: the clip let go, and the run made again animates that shot only', () => {
    const aside = withTakeClipRejected(withClip(), 't1', talked, 50);
    const other = scene({}, 's2');
    const dropped = withRejectedClipDropped(aside, 't1');
    assert.equal(dropped.takes[0]!.rejectedClip, undefined);
    assert.equal(keptClipNeeded(dropped, [dropped]), true);
    const done: SceneRun = normalizeSceneRun({
      id: 'r',
      castId: 'c',
      label: 'Run',
      items: [
        { sceneId: 's1', include: true },
        { sceneId: 's2', include: true },
      ],
      state: 'done',
      maxTakes: 2,
      maxMinutes: 60,
      outcomes: { s1: 'landed', s2: 'landed' },
      flagged: { s1: 'talked on every try', s2: 'a face check' },
      auto: { keep: true, redo: 0, animate: true, animateOnly: 'lines' },
      log: [],
      createdAt: 1,
      updatedAt: 1,
    })!;
    const again = makeAnotherClipRun(done, { id: 's1', name: 'Window' }, 70);
    assert.equal(again.state, 'prepared');
    assert.equal(again.id, 'r');
    assert.deepEqual(
      again.items.map(item => [item.sceneId, item.include]),
      [
        ['s1', true],
        ['s2', false],
      ]
    );
    assert.deepEqual(again.flagged, { s2: 'a face check' }, 'the other shot stays on To check');
    assert.equal(again.log.at(-1)?.detail, 'Window: another clip');
    assert.deepEqual(nextRunStep(again, [dropped, other], 70), { kind: 'animate', sceneId: 's1' });
  });

  it('To check: "talked on every try" taken off, the rest of the line kept', () => {
    const base = normalizeSceneRun({
      id: 'r',
      castId: 'c',
      items: [],
      log: [],
      flagged: { s1: 'a face check; talked on every try', s2: 'talked on every try' },
    })!;
    const one = withRunTalkedOff(base, 's1', 5);
    assert.deepEqual(one.flagged, { s1: 'a face check', s2: 'talked on every try' });
    const two = clipAnywayRun(one, { id: 's2', name: 'Window' }, 6);
    assert.deepEqual(two.flagged, { s1: 'a face check' });
    assert.match(two.log.at(-1)?.detail ?? '', /^Window: its clip that talked is used anyway/);
    assert.equal(withRunTalkedOff(two, 's1'), two);
  });
});
