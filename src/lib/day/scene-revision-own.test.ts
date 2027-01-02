import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  animateKeptHref,
  cardClipJob,
  normalizeSceneRun,
  runKeptByHandEntries,
  runKeptByHandLines,
  withRunKeptByHand,
  type SceneRun,
} from './scene-run';
import {
  createScene,
  keepSceneTake,
  normalizeSceneRunBase,
  removeSceneTake,
  sceneFromServerRun,
  sceneOwnFingerprints,
  sceneRevised,
  sceneRunBaseOf,
  sceneWorkingBaseOf,
  sceneWorkingPatch,
  serverScenePatch,
  setSceneTakeNotes,
  setSceneTakeReview,
  withRejectedClipUsed,
  withTakeClipRejected,
  workingWriteBack,
  type SavedScene,
  type SceneTake,
} from './scenes';

/**
 * Scene revision design, step 4 — the user's decision (2026-12-07): "Name, kept take and notes
 * during a run: these are my edits too. A take I keep by hand, a note or rating I write, or a
 * name I change during a run must not be replaced by the run's update. Apply the same rule to
 * them. If the run and I both keep a take for the same shot, mine wins and the run's choice is
 * listed in 'What it did'." The page reads the run's Scene against the base it sent
 * (RunPatch.sceneBase.own, sceneRunBaseOf): changed by you only → yours; by the run only → the
 * run's; both → yours.
 */
const CAST = 'mara';
const take = (id: string, at: number): SceneTake => ({
  id,
  promptId: id,
  imageUrl: `/${id}.png`,
  at,
});
const start: SavedScene = {
  ...createScene({
    castId: CAST,
    id: 's1',
    name: 'Kitchen',
    slot: { id: 'morning', label: 'Morning', location: 'kitchen', line: 'Coffee first.' } as never,
    now: 1000,
  }),
  takes: [take('t1', 1100), take('t2', 1200)],
  keptTakeId: 't1',
  rev: 3,
};
// What the run sent last of it (here: what it started from).
const base = sceneRunBaseOf(start);
const renamed = (scene: SavedScene, name: string, now = 2000) =>
  sceneRevised(scene, { ...scene, name, updatedAt: now });
/** A take the run rendered landing on its copy (and, when `keep`, kept by its keep-best). */
const landed = (scene: SavedScene, id: string, keep = false, now = 2500): SavedScene => {
  const withIt = sceneRevised(scene, {
    ...scene,
    takes: [...scene.takes, take(id, now)],
    updatedAt: now,
  });
  return keep ? keepSceneTake(withIt, id, now) : withIt;
};
const merge = (page: SavedScene, server: SavedScene) => sceneFromServerRun(page, server, base);
const takeOf = (scene: SavedScene, id: string) => scene.takes.find(entry => entry.id === id);

describe('the run’s update keeps what you set on a Scene (name, kept take, notes)', () => {
  describe('a clip the run set aside because it talked', () => {
    const withClip: SavedScene = {
      ...start,
      takes: [{ ...take('t1', 1100), clipUrl: '/c1.mp4', clipPromptId: 'c1' }, take('t2', 1200)],
    };
    for (const talksAtSec of [2, undefined]) {
      const aside = withTakeClipRejected(
        withClip,
        't1',
        { clipUrl: '/c1.mp4', reason: 'talked', talksAtSec },
        1500
      );
      it(`you used it anyway, ${talksAtSec ? 'heard when it talks' : 'not heard when (an empty mark)'}: it stays`, () => {
        const page = withRejectedClipUsed(aside, 't1', undefined, 2000);
        const kept = takeOf(sceneFromServerRun(page, aside, sceneRunBaseOf(aside)).scene, 't1')!;
        assert.equal(kept.clipUrl, '/c1.mp4');
        assert.equal(kept.clipPromptId, 'c1');
        assert.deepEqual(kept.clipTalks, talksAtSec ? { atSec: talksAtSec } : {});
        assert.equal(kept.rejectedClip, undefined);
      });
    }
    it('the page only hasn’t heard yet that it was set aside: it stays aside', () => {
      const aside = withTakeClipRejected(withClip, 't1', { clipUrl: '/c1.mp4', reason: 'talked' }, 1500);
      const kept = takeOf(sceneFromServerRun(withClip, aside, sceneRunBaseOf(withClip)).scene, 't1')!;
      assert.equal(kept.clipUrl, undefined);
      assert.ok(kept.rejectedClip);
    });
  });

  describe('its name', () => {
    it('you renamed it: yours stays, the run’s take lands', () => {
      const merged = merge(renamed(start, 'Kitchen, dawn'), landed(start, 'job-1'));
      assert.equal(merged.scene.name, 'Kitchen, dawn');
      assert.ok(takeOf(merged.scene, 'job-1'));
    });
    it('only the run’s copy has another name: the run’s', () => {
      const merged = merge(start, landed(renamed(start, 'Kitchen (run)'), 'job-1'));
      assert.equal(merged.scene.name, 'Kitchen (run)');
    });
    it('both renamed it: yours', () => {
      const merged = merge(
        renamed(start, 'Kitchen, dawn'),
        landed(renamed(start, 'Kitchen (run)'), 'job-1')
      );
      assert.equal(merged.scene.name, 'Kitchen, dawn');
    });
  });

  describe('its kept take', () => {
    it('you kept another by hand: yours, and nothing for What it did', () => {
      const merged = merge(keepSceneTake(start, 't2', 2000), landed(start, 'job-1'));
      assert.equal(merged.scene.keptTakeId, 't2');
      assert.equal(merged.runKept, undefined);
    });
    it('only the run kept one (its keep-best): the run’s', () => {
      const merged = merge(start, landed(start, 'job-1', true));
      assert.equal(merged.scene.keptTakeId, 'job-1');
      assert.equal(merged.runKept, undefined);
    });
    it('both kept one: yours wins, the run’s choice is returned for What it did', () => {
      const merged = merge(keepSceneTake(start, 't2', 2000), landed(start, 'job-1', true));
      assert.equal(merged.scene.keptTakeId, 't2');
      assert.equal(merged.runKept, 'job-1');
      assert.ok(takeOf(merged.scene, 'job-1'), 'the run’s take still lands');
    });
    it('both kept the same take: no clash', () => {
      const page = keepSceneTake(landed(start, 'job-1'), 'job-1', 2600);
      const merged = merge(page, landed(start, 'job-1', true));
      assert.equal(merged.scene.keptTakeId, 'job-1');
      assert.equal(merged.runKept, undefined);
    });
    it('you rejected the take the run kept: not kept — it is listed', () => {
      const first = landed(start, 'job-1');
      const page = setSceneTakeReview(merge(start, first).scene, 'job-1', 'rejected', 2700);
      // The run's next patch keeps job-1; its base is what it sent before.
      const server = keepSceneTake(landed(first, 'job-2', false, 2800), 'job-1', 2900);
      const merged = sceneFromServerRun(page, server, sceneRunBaseOf(first));
      assert.equal(merged.scene.keptTakeId, 't1', 'your kept take stays');
      assert.equal(takeOf(merged.scene, 'job-1')?.review, 'rejected');
      assert.equal(merged.runKept, 'job-1');
    });
    it('you let your kept take go and the run kept one: none kept, as you left it', () => {
      const { keptTakeId: _k, ...none } = start;
      const page = sceneRevised(start, { ...none, updatedAt: 2000 });
      const merged = merge(page, landed(start, 'job-1', true));
      assert.equal(merged.scene.keptTakeId, undefined);
      assert.equal(merged.runKept, 'job-1');
    });
    it('the take you kept was taken out by the run (withheld): the run’s kept take', () => {
      const page = keepSceneTake(start, 't2', 2000);
      const server = sceneRevised(start, {
        ...start,
        takes: [take('t1', 1100)],
        removedTakeIds: ['t2'],
        updatedAt: 2500,
      });
      const merged = merge(page, server);
      assert.equal(merged.scene.keptTakeId, 't1');
      assert.equal(takeOf(merged.scene, 't2'), undefined);
    });
  });

  describe('a take’s note, stars and review', () => {
    it('you wrote a note and rated a take: yours stay', () => {
      const page = setSceneTakeNotes(start, 't2', { note: 'best face', stars: 4 }, 2000);
      const merged = merge(page, landed(start, 'job-1'));
      assert.equal(takeOf(merged.scene, 't2')?.note, 'best face');
      assert.equal(takeOf(merged.scene, 't2')?.stars, 4);
    });
    it('only the run wrote a note (Kept by the run — check it): the run’s', () => {
      const server = setSceneTakeNotes(
        landed(start, 'job-1'),
        't2',
        { note: 'Kept by the run — check it: hands' },
        2600
      );
      const merged = merge(start, server);
      assert.equal(takeOf(merged.scene, 't2')?.note, 'Kept by the run — check it: hands');
    });
    it('both wrote a note on the same take: yours; the run’s other fields still land', () => {
      const page = setSceneTakeNotes(start, 't2', { note: 'hands wrong' }, 2000);
      const server = sceneRevised(start, {
        ...start,
        takes: [
          take('t1', 1100),
          { ...take('t2', 1200), note: 'Kept by the run — check it', clipUrl: '/t2.mp4' },
        ],
        updatedAt: 2600,
      });
      const merged = merge(page, server);
      assert.equal(takeOf(merged.scene, 't2')?.note, 'hands wrong');
      assert.equal(takeOf(merged.scene, 't2')?.clipUrl, '/t2.mp4', 'its clip landed');
    });
    it('stars: run only → the run’s; both → yours', () => {
      const server = setSceneTakeNotes(start, 't1', { stars: 2 }, 2600);
      assert.equal(takeOf(merge(start, server).scene, 't1')?.stars, 2);
      const page = setSceneTakeNotes(start, 't1', { stars: 5 }, 2000);
      assert.equal(takeOf(merge(page, server).scene, 't1')?.stars, 5);
    });
    it('a note you cleared stays cleared', () => {
      const noted = setSceneTakeNotes(start, 't2', { note: 'old note' }, 1500);
      const page = setSceneTakeNotes(noted, 't2', { note: '' }, 2000);
      const merged = sceneFromServerRun(page, landed(noted, 'job-1'), sceneRunBaseOf(noted));
      assert.equal(takeOf(merged.scene, 't2')?.note, undefined);
    });
    it('review: yours (rejected) stays; the run’s alone lands; both → yours', () => {
      const page = setSceneTakeReview(start, 't2', 'rejected', 2000);
      assert.equal(takeOf(merge(page, landed(start, 'job-1')).scene, 't2')?.review, 'rejected');
      const server = setSceneTakeReview(start, 't2', 'approved', 2600);
      assert.equal(takeOf(merge(start, server).scene, 't2')?.review, 'approved');
      assert.equal(takeOf(merge(page, server).scene, 't2')?.review, 'rejected');
    });
  });

  describe('the takes themselves', () => {
    it('a take you took out stays out; the run’s new takes land', () => {
      const page = removeSceneTake(start, 't2', 2000);
      const merged = merge(page, landed(start, 'job-1'));
      assert.deepEqual(
        merged.scene.takes.map(entry => entry.id),
        ['t1', 'job-1']
      );
      assert.ok(merged.scene.removedTakeIds?.includes('t2'));
    });
    it('a take only the page has stays', () => {
      const page = sceneRevised(start, {
        ...start,
        takes: [...start.takes, take('mine', 2100)],
        updatedAt: 2100,
      });
      const merged = merge(page, landed(start, 'job-1'));
      assert.deepEqual(
        merged.scene.takes.map(entry => entry.id),
        ['t1', 't2', 'mine', 'job-1']
      );
    });
    it('a continuous take you switched on stays on', () => {
      const page = sceneRevised(start, { ...start, continuousTake: true, updatedAt: 2000 });
      assert.equal(merge(page, landed(start, 'job-1')).scene.continuousTake, true);
    });
    it('nothing of yours changed: the run’s Scene as it sent it', () => {
      const server = landed(start, 'job-1', true);
      const { pendingEdit: _p, ...rest } = server;
      assert.deepEqual(merge(start, server).scene, rest);
    });
  });

  describe('old data', () => {
    it('a base with no `own` (a patch sent before): name, kept take and notes are the run’s, as step 4 had it', () => {
      const page = setSceneTakeNotes(
        keepSceneTake(renamed(start, 'Kitchen, dawn'), 't2', 2000),
        't2',
        { note: 'best face' },
        2000
      );
      const merged = sceneFromServerRun(page, landed(start, 'job-1', true), sceneWorkingBaseOf(start));
      assert.equal(merged.scene.name, 'Kitchen');
      assert.equal(merged.scene.keptTakeId, 'job-1');
      assert.equal(takeOf(merged.scene, 't2')?.note, undefined);
      assert.equal(merged.runKept, undefined);
    });
    it('no base at all: the run’s Scene whole', () => {
      const merged = sceneFromServerRun(renamed(start, 'Kitchen, dawn'), start, undefined);
      assert.equal(merged.decision, 'unknown');
      assert.equal(merged.scene.name, 'Kitchen');
    });
    it('Scenes with no revision: the same rule (it never reads the revision)', () => {
      const { rev: _rev, ...old } = start;
      const oldScene = old as SavedScene;
      const page = keepSceneTake(oldScene, 't2', 2000);
      const merged = sceneFromServerRun(
        page,
        landed(oldScene, 'job-1', true),
        sceneRunBaseOf(oldScene)
      );
      assert.equal(merged.scene.keptTakeId, 't2');
      assert.equal(merged.runKept, 'job-1');
    });
  });

  describe('the base record (normalizeSceneRunBase)', () => {
    it('reads back what was sent; a base with no own reads as before', () => {
      assert.deepEqual(normalizeSceneRunBase(JSON.parse(JSON.stringify(base))), base);
      assert.deepEqual(normalizeSceneRunBase(sceneWorkingBaseOf(start)), sceneWorkingBaseOf(start));
      assert.equal(normalizeSceneRunBase({ own: {} }), undefined);
    });
    it('drops bad fingerprints, keeps the rest', () => {
      const read = normalizeSceneRunBase({
        ...sceneWorkingBaseOf(start),
        own: { name: 'abc12', keptTakeId: 'NOT OK', 'take:t1:note': 5, list: ['x'] },
      });
      assert.deepEqual(read?.own, { name: 'abc12' });
      assert.equal(normalizeSceneRunBase({ ...sceneWorkingBaseOf(start), own: [1] })?.own, undefined);
    });
    it('fingerprints only what is set: name and kept take here, no take notes', () => {
      assert.deepEqual(Object.keys(sceneOwnFingerprints(start)).sort(), ['keptTakeId', 'name']);
    });
  });

  describe('the open Scene (serverScenePatch)', () => {
    it('both kept a take: the card shows yours; runKept goes up to the page', () => {
      const page = keepSceneTake(start, 't2', 2000);
      const applied = serverScenePatch(
        { ...sceneWorkingPatch(page), activeSceneId: 's1' },
        [page],
        landed(start, 'job-1', true),
        base
      );
      assert.equal(applied.scenes[0]!.keptTakeId, 't2');
      assert.equal(applied.runKept, 'job-1');
      assert.equal(applied.working?.stills?.[0]?.promptId, 't2');
    });
  });
});

describe('What it did lists the run’s kept take that yours stood over (scene-run.ts)', () => {
  const run: SceneRun = normalizeSceneRun({
    id: 'run-1',
    castId: CAST,
    items: [{ sceneId: 's1', include: true }],
    state: 'running',
    log: [],
  })!;
  const page = {
    ...keepSceneTake(landed(start, 'job-1'), 't2', 2000),
  };

  it('a clash recorded: one line naming the shot and the run’s take', () => {
    const next = withRunKeptByHand(run, undefined, { sceneId: 's1', runKept: 'job-1' })!;
    assert.deepEqual(next.keptByHand, { s1: 'job-1' });
    assert.deepEqual(runKeptByHandLines(next, [page]), [
      'Kept your take for Kitchen; the run would have kept take 3.',
    ]);
  });

  it('carried over the server’s next record of the same run; not onto another run', () => {
    const mine = withRunKeptByHand(run, undefined, { sceneId: 's1', runKept: 'job-1' })!;
    const fromServer = { ...run, position: 1 };
    assert.deepEqual(withRunKeptByHand(fromServer, mine)?.keptByHand, { s1: 'job-1' });
    const another = { ...run, id: 'run-2' };
    assert.equal(withRunKeptByHand(another, mine)?.keptByHand, undefined);
    assert.equal(withRunKeptByHand(fromServer, run), fromServer, 'nothing to carry: the same record');
  });

  it('you later keep the run’s take: no line, and the entry goes once the run sends it kept', () => {
    const mine = withRunKeptByHand(run, undefined, { sceneId: 's1', runKept: 'job-1' })!;
    const agreed = keepSceneTake(page, 'job-1', 3000);
    assert.deepEqual(runKeptByHandLines(mine, [agreed]), []);
    const cleared = withRunKeptByHand(run, mine, {
      sceneId: 's1',
      kept: 'job-1',
      sent: 'job-1',
    })!;
    assert.equal(cleared.keptByHand, undefined);
  });

  it('kept nothing, rejected, or taken out: said so', () => {
    const mine = withRunKeptByHand(run, undefined, { sceneId: 's1', runKept: 'job-1' })!;
    const { keptTakeId: _k, ...none } = page;
    assert.match(runKeptByHandLines(mine, [none as SavedScene])[0]!, /no take kept, as you left it/);
    const rejected = setSceneTakeReview(none as SavedScene, 'job-1', 'rejected', 3000);
    assert.match(runKeptByHandLines(mine, [rejected])[0]!, /you rejected take 3/);
    const out = removeSceneTake(page, 'job-1', 3000);
    assert.match(runKeptByHandLines(mine, [out])[0]!, /a take you took out/);
  });

  it('stored: read back; malformed entries dropped; old runs have none', () => {
    const stored = normalizeSceneRun({ ...run, keptByHand: { s1: 'job-1', s2: 7, s3: ' ' } });
    assert.deepEqual(stored?.keptByHand, { s1: 'job-1' });
    assert.equal(normalizeSceneRun({ ...run, keptByHand: 'x' })?.keptByHand, undefined);
    assert.equal(normalizeSceneRun(run)?.keptByHand, undefined);
  });
});

/**
 * The user's rule (2026-12-07), until the run re-reads the kept take before animating: "when my
 * kept take wins and the run animates its own, 'What it did' says so: 'Animated take 3; your kept
 * take 5 has no clip yet', with a button to animate it."
 */
describe('What it did: the run animated its take, your kept take has no clip yet', () => {
  const run: SceneRun = normalizeSceneRun({
    id: 'run-1',
    castId: CAST,
    items: [{ sceneId: 's1', include: true }],
    state: 'done',
    log: [],
  })!;
  const mine = withRunKeptByHand(run, undefined, { sceneId: 's1', runKept: 'job-1' })!;
  const page = keepSceneTake(landed(start, 'job-1'), 't2', 2000);
  const withClip = (scene: SavedScene, takeId: string): SavedScene => ({
    ...scene,
    takes: scene.takes.map(entry =>
      entry.id === takeId ? { ...entry, clipUrl: `/clips/${takeId}.mp4` } : entry
    ),
  });
  const animated = withClip(page, 'job-1');

  it('the run’s take animated and yours not: the line, in the take numbers the strip shows', () => {
    assert.deepEqual(runKeptByHandEntries(mine, [animated]), [
      {
        sceneId: 's1',
        sceneName: 'Kitchen',
        line: 'Animated take 3; your kept take 2 has no clip yet.',
        needsClip: { takeId: 't2', take: 2, running: false },
      },
    ]);
    // It replaces the shot's "Kept your take" line: one line, not two.
    assert.deepEqual(runKeptByHandLines(mine, [animated]), [
      'Kitchen: Animated take 3; your kept take 2 has no clip yet.',
    ]);
  });

  it('your kept take already has a clip: no such line (the kept line stays)', () => {
    const both = withClip(animated, 't2');
    const entries = runKeptByHandEntries(mine, [both]);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.needsClip, undefined);
    assert.equal(entries[0]!.line, 'Kept your take for Kitchen; the run would have kept take 3.');
  });

  it('the run’s take has no clip: the kept line, no button', () => {
    const entries = runKeptByHandEntries(mine, [page]);
    assert.equal(entries[0]!.needsClip, undefined);
    assert.match(entries[0]!.line, /^Kept your take for Kitchen/);
  });

  it('your kept take’s clip job going: the line stays, its button waits (running)', () => {
    const running = (sceneId: string, takeId: string) => sceneId === 's1' && takeId === 't2';
    assert.equal(runKeptByHandEntries(mine, [animated], running)[0]!.needsClip?.running, true);
    const other = (sceneId: string, takeId: string) => sceneId === 's1' && takeId === 'job-1';
    assert.equal(runKeptByHandEntries(mine, [animated], other)[0]!.needsClip?.running, false);
  });

  it('no keptByHand on the run, or you kept the run’s take: nothing', () => {
    assert.deepEqual(runKeptByHandEntries(run, [animated]), []);
    assert.deepEqual(runKeptByHandEntries(null, [animated]), []);
    assert.deepEqual(runKeptByHandEntries(mine, [keepSceneTake(animated, 'job-1', 3000)]), []);
  });

  it('the card’s clip job: only while queued or rendering', () => {
    assert.deepEqual(cardClipJob('s1', { promptId: 't2', clipStatus: 'queued' }), {
      sceneId: 's1',
      takeId: 't2',
    });
    assert.deepEqual(cardClipJob('s1', { promptId: 't2', clipStatus: 'running' })?.takeId, 't2');
    assert.equal(cardClipJob('s1', { promptId: 't2', clipStatus: 'completed' }), null);
    assert.equal(cardClipJob('s1', { promptId: 't2', clipStatus: 'error' }), null);
    assert.equal(cardClipJob(null, { promptId: 't2', clipStatus: 'queued' }), null);
    assert.equal(cardClipJob('s1', undefined), null);
  });

  it('Animate take n opens Shot on the Scene with its kept take ready to animate', () => {
    assert.equal(animateKeptHref('s1', CAST), `/scene?character=${CAST}&scene=s1&animate=kept`);
    assert.equal(animateKeptHref('s 1', null, '/m/scene'), '/m/scene?scene=s+1&animate=kept');
  });
});

/**
 * The screen side (the user's rule, 2026-12-07): "treat the screen side as the run's own field
 * when the run set it: it lands like takes and checks, and never counts as an edit or raises a
 * chooser; if I set a side by hand, mine stands and the run doesn't replace it." A server run sets
 * it (run-take-server.ts slotWithScreenSide): poseLead in a two-shot, poseLookSide alone.
 */
describe('the screen side a run sets is its own field', () => {
  const twoShot: SavedScene = {
    ...createScene({
      castId: CAST,
      id: 's3',
      name: 'Doorway',
      slot: {
        id: 'evening',
        label: 'Evening',
        location: 'doorway',
        line: 'You came back.',
        poseLead: 'left',
      } as never,
      fromScript: { scriptId: 'sc1', sceneId: 'int-door', shotId: 'int-door~1' },
      now: 1000,
    }),
    rev: 2,
  };
  const alone: SavedScene = {
    ...twoShot,
    id: 's4',
    slot: { ...twoShot.slot, poseLead: undefined, poseLook: 'partner' } as never,
  };
  const withSlot = (scene: SavedScene, slot: Record<string, unknown>, now = 2000) =>
    sceneRevised(scene, { ...scene, slot: { ...scene.slot, ...slot } as never, updatedAt: now });

  it('the run set the side and you edited the line: no chooser, your line, the run’s side', () => {
    const page = withSlot(twoShot, { line: 'You came back early.' });
    const server = landed(withSlot(twoShot, { poseLead: 'right' }, 2400), 'job-1');
    const merged = sceneFromServerRun(page, server, sceneRunBaseOf(twoShot));
    assert.notEqual(merged.decision, 'conflict');
    assert.equal(merged.scene.pendingEdit, undefined);
    assert.equal(merged.scene.slot.line, 'You came back early.');
    assert.equal(merged.scene.slot.poseLead, 'right');
  });

  it('only the run set the side: it lands, no edit of yours', () => {
    const server = landed(withSlot(alone, { poseLookSide: 'right' }, 2400), 'job-1');
    const merged = sceneFromServerRun(alone, server, sceneRunBaseOf(alone));
    assert.equal(merged.scene.slot.poseLookSide, 'right');
    assert.equal(merged.scene.pendingEdit, undefined);
  });

  it('you set the side by hand on the shot: yours stands over the run’s', () => {
    const page = withSlot(alone, { poseLookSide: 'left' });
    const server = landed(withSlot(alone, { poseLookSide: 'right' }, 2400), 'job-1');
    const merged = sceneFromServerRun(page, server, sceneRunBaseOf(alone));
    assert.equal(merged.scene.slot.poseLookSide, 'left');
    assert.equal(merged.scene.pendingEdit, undefined);
  });

  it('you swapped its side for the script scene (Short’s card, set): it stands', () => {
    const server = landed(withSlot(twoShot, { poseLead: 'right' }, 2400), 'job-1');
    const applied = serverScenePatch(
      { scriptSides: { 'sc1|int-door': { lead: 'left', set: true } } },
      [twoShot],
      server,
      sceneRunBaseOf(twoShot)
    );
    assert.equal(applied.scenes[0]!.slot.poseLead, 'left');
    // A side only read (not set by you) doesn't hold it back.
    const read = serverScenePatch(
      { scriptSides: { 'sc1|int-door': { lead: 'left' } } },
      [twoShot],
      server,
      sceneRunBaseOf(twoShot)
    );
    assert.equal(read.scenes[0]!.slot.poseLead, 'right');
  });

  it('the open card being edited: the side goes on it and its next write-back is no clash', () => {
    const card = {
      ...sceneWorkingPatch(twoShot),
      activeSceneId: 's3',
      slots: [{ ...twoShot.slot, line: 'You came back ear' }],
    };
    const server = landed(withSlot(twoShot, { poseLead: 'right' }, 2400), 'job-1');
    const applied = serverScenePatch(card as never, [twoShot], server, sceneRunBaseOf(twoShot));
    const slot = applied.working?.slots?.[0] as { line?: string; poseLead?: string };
    assert.equal(slot.line, 'You came back ear', 'your typing stays');
    assert.equal(slot.poseLead, 'right', 'the run’s side on the card');
    const saved = applied.scenes[0]!;
    const back = workingWriteBack(saved, { ...card, ...applied.working } as never, 3000);
    assert.equal(back.decision, 'record');
    assert.equal(back.scene.slot.line, 'You came back ear');
    assert.equal(back.scene.slot.poseLead, 'right');
  });

  it('old data: a base with no side-less shot (sent before) — the side counts as an edit, as before', () => {
    const page = withSlot(twoShot, { line: 'You came back early.' });
    const server = landed(withSlot(twoShot, { poseLead: 'right' }, 2400), 'job-1');
    const merged = sceneFromServerRun(page, server, sceneWorkingBaseOf(twoShot));
    assert.equal(merged.decision, 'conflict');
  });
});
