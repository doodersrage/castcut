import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { closeStudioDb } from '../sqlite/studio-db';
import { readSceneScripts, removeSceneScript, writeSceneScript } from '../sqlite/scene-scripts';
import { readServerNotices } from '../sqlite/server-notices';
import { restartServerJobsForTest } from '../sqlite/server-jobs';
import { parseScript, type ScriptScene } from '@/lib/script/parse';
import {
  carryOnAutopilotJob,
  getAutopilotJob,
  markAutopilotStarted,
  markAutopilotVoices,
  setAutopilotWatchedMsForTest,
  pendingAutopilotJob,
  resetAutopilotJobsForTest,
  resumeAutopilotJobs,
  setAutopilotStepsForTest,
  startAutopilotJob,
  type AutopilotJobStart,
} from './autopilot-job-server';
import {
  autopilotMinutesBeforeRun,
  DEFAULT_EPISODE_AUTOPILOT,
  sceneTextOf,
  scenesToRedraft,
} from './episode-autopilot';
import { createScript, normalizeSavedScript, SCRIPTS_PER_CAST } from './scene-scripts';
import { shotsForScene, shotsMark, type PlannedShot } from './script-shots';
import { fallbackLines } from '../llm/fallback-tally';

const SOURCE = `Title: The Harbour

INT. CAFE - DAY

Nora wipes the counter.

NORA
Morning.

FISHERMAN
The usual.

EXT. HARBOUR - DUSK

The boats come in.

FISHERMAN
Rough out there.

NORA
Always is.

INT. CAFE - NIGHT

Nora locks up alone.
`;

const waitFor = async (check: () => boolean, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

const shot = (scene: ScriptScene, n: number): PlannedShot =>
  ({
    id: `${scene.id}~${n}`,
    sceneId: scene.id,
    purpose: 'establishing',
    framing: 'wide',
    who: [],
    seconds: 3,
  }) as unknown as PlannedShot;

describe('the episode autopilot’s steps before the run, on the server (stage 1)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  let drafted: Array<{ scene: string; key?: unknown; adult: boolean }> = [];
  let reads = 0;
  const start = (over: Partial<AutopilotJobStart> = {}) =>
    startAutopilotJob({
      castId: 'cast-nora',
      source: SOURCE,
      pilot: DEFAULT_EPISODE_AUTOPILOT,
      cast: [{ id: 'cast-nora', name: 'Nora' }],
      inUse: [],
      llm: { llmEnabled: true },
      adult: false,
      scope: 'global',
      owner: null,
      ...over,
    });
  const stored = () => readSceneScripts('global').scripts.map(entry => normalizeSavedScript(entry)!);

  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-autopilot-job-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    drafted = [];
    reads = 0;
    setAutopilotStepsForTest({
      draft: async (scene, llm, adult) => {
        drafted.push({ scene: scene.id, key: llm.llmApiKey, adult });
        await new Promise(resolve => setTimeout(resolve, 2));
        // The night scene: the LLM says nothing usable — the rules draft it.
        if (scene.heading.includes('NIGHT')) throw new Error('nothing usable');
        return [shot(scene, 1), shot(scene, 2)];
      },
      read: async () => {
        reads += 1;
        return 'SCENE 1 | REPEAT | The counter again.';
      },
    });
  });
  afterEach(() => {
    setAutopilotStepsForTest(null);
    resetAutopilotJobsForTest();
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('keeps the script, confirms Who’s who, reads it through, drafts each scene, then waits', async () => {
    const job = start();
    await waitFor(() => getAutopilotJob(job.id)?.status === 'ready');
    const done = getAutopilotJob(job.id)!;
    const [script] = stored();
    assert.ok(script);
    assert.equal(done.scriptId, script!.id);
    assert.equal(done.title, 'The Harbour');
    // Nora is the Cast's Nora; the fisherman speaks in two scenes: a part to make Cast.
    assert.deepEqual(script!.castMap, { NORA: 'cast-nora' });
    assert.deepEqual(done.toCast, ['Fisherman']);
    assert.equal(reads, 1);
    assert.ok(script!.readNotes?.length);
    // Every scene planned: the LLM's two shots, and the rules' where the LLM said nothing.
    const parsed = parseScript(script!.source);
    assert.equal(done.scenes, 3);
    assert.equal(done.drafted, 3);
    assert.deepEqual(drafted.map(entry => entry.scene), parsed.scenes.map(scene => scene.id));
    assert.equal(shotsForScene(script!.shots, parsed.scenes[0]!.id).length, 2);
    assert.ok(shotsForScene(script!.shots, parsed.scenes[2]!.id).length >= 1);
    assert.equal(done.draftedText[parsed.scenes[1]!.id], sceneTextOf(parsed.scenes[1]!));
    // No silent fallbacks: the night scene the rules planned is counted, and why.
    assert.deepEqual(done.ruledScenes, { [parsed.scenes[2]!.id]: 'unreadable' });
    assert.deepEqual(
      fallbackLines(done.fallbacks),
      ['Shot plans: 1 of 3 scenes planned by the rules, not the LLM — its reply could not be read.']
    );
    // The page was watching (it started it): no notice.
    assert.equal(readServerNotices({ owner: null, sinceAt: 0 }).notices.length, 0);
    assert.equal(pendingAutopilotJob(null, 'cast-nora')?.id, job.id);
    markAutopilotStarted(job.id);
    assert.equal(getAutopilotJob(job.id)?.status, 'started');
    assert.equal(pendingAutopilotJob(null, 'cast-nora'), null);
  });

  it('with the LLM off: the rules draft every scene and nothing is read through', async () => {
    const job = start({ llm: { llmEnabled: false } });
    await waitFor(() => getAutopilotJob(job.id)?.status === 'ready');
    assert.equal(drafted.length, 0);
    assert.equal(reads, 0);
    assert.deepEqual(fallbackLines(getAutopilotJob(job.id)!.fallbacks), [
      'The read-through: 1 pass skipped (no notes to review), not the LLM — the LLM is off.',
      'Shot plans: 3 of 3 scenes planned by the rules, not the LLM — the LLM is off (3).',
    ]);
    const [script] = stored();
    for (const scene of parseScript(script!.source).scenes) {
      assert.ok(shotsForScene(script!.shots, scene.id).length >= 1);
    }
  });

  it('with no page watching, the review point is one notice: what is waiting, nothing rendered', async () => {
    const job = start({ watched: false });
    await waitFor(() => readServerNotices({ owner: null, sinceAt: 0 }).notices.length === 1);
    const [notice] = readServerNotices({ owner: null, sinceAt: 0 }).notices;
    assert.equal(notice!.title, 'One click needed: make Fisherman a Cast member');
    assert.match(notice!.body ?? '', /Rendering hasn’t begun\./);
    assert.match(notice!.body ?? '', /6 shots|[0-9]+ shots/);
    assert.match(notice!.body ?? '', /Shot plans: 1 of 3 scenes planned by the rules/);
    assert.equal(notice!.href, `/script?character=cast-nora&autopilot=${job.id}`);
  });

  it('waiting on voices before a run that makes talking clips: the notice says a voice needs choosing', async () => {
    const job = start();
    await waitFor(() => getAutopilotJob(job.id)?.status === 'ready');
    setAutopilotWatchedMsForTest(30);
    try {
      const waiting = markAutopilotVoices(job.id, [
        { id: 'cast-fish', name: 'Fisherman' },
        { id: 'cast-ann', name: 'Ann' },
        { id: '', name: 'nobody' },
        'junk',
      ]);
      assert.deepEqual(waiting?.voices, [
        { id: 'cast-fish', name: 'Fisherman' },
        { id: 'cast-ann', name: 'Ann' },
      ]);
      // The page went: no one asks, so the notice says why the run waits.
      await waitFor(() => readServerNotices({ owner: null, sinceAt: 0 }).notices.length === 1);
      const [notice] = readServerNotices({ owner: null, sinceAt: 0 }).notices;
      assert.equal(
        notice!.title,
        'One click needed: choose voices for Fisherman and Ann before “The Harbour” renders'
      );
      assert.match(notice!.body ?? '', /makes talking clips/);
      assert.match(notice!.body ?? '', /Rendering hasn’t begun\./);
      assert.equal(notice!.href, `/script?character=cast-nora&autopilot=${job.id}`);
      // Kept on the job: the review point lists them again, after a restart too.
      resetAutopilotJobsForTest();
      assert.equal(getAutopilotJob(job.id)?.voices?.length, 2);
      // Started: no longer waiting.
      markAutopilotStarted(job.id);
      assert.equal(markAutopilotVoices(job.id, [{ id: 'x', name: 'X' }])?.status, 'started');
    } finally {
      setAutopilotWatchedMsForTest(null);
    }
  });

  it('a page still asking while it waits on voices: no notice', async () => {
    const job = start();
    await waitFor(() => getAutopilotJob(job.id)?.status === 'ready');
    setAutopilotWatchedMsForTest(60);
    try {
      markAutopilotVoices(job.id, [{ id: 'cast-fish', name: 'Fisherman' }]);
      for (let i = 0; i < 12; i += 1) {
        getAutopilotJob(job.id);
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      assert.equal(readServerNotices({ owner: null, sinceAt: 0 }).notices.length, 0);
      // An empty list: no longer waiting on voices.
      assert.equal(markAutopilotVoices(job.id, [])?.voices, undefined);
    } finally {
      setAutopilotWatchedMsForTest(null);
    }
  });

  it('a read-through reply it can’t read is counted, not taken as “no notes”', async () => {
    setAutopilotStepsForTest({
      draft: async scene => [shot(scene, 1)],
      read: async () => 'This script is lovely, well done.',
    });
    const job = start();
    await waitFor(() => getAutopilotJob(job.id)?.status === 'ready');
    assert.deepEqual(fallbackLines(getAutopilotJob(job.id)!.fallbacks), [
      'The read-through: 1 pass skipped (no notes to review), not the LLM — its reply could not be read.',
    ]);
    assert.equal(stored()[0]!.readNotes, undefined);
    resetAutopilotJobsForTest();
    setAutopilotStepsForTest({ draft: async scene => [shot(scene, 1)], read: async () => 'NO NOTES' });
    const again = start({ source: SOURCE.replace('The Harbour', 'The Harbour 2') });
    await waitFor(() => getAutopilotJob(again.id)?.status === 'ready');
    assert.deepEqual(fallbackLines(getAutopilotJob(again.id)!.fallbacks), []);
  });

  it('over the script limit it stops and asks, archiving nothing; it carries on once there is room', async () => {
    for (let n = 0; n < SCRIPTS_PER_CAST; n += 1) {
      writeSceneScript('global', createScript({ castId: 'cast-nora', source: `INT. ROOM ${n} - DAY\n\nA room.\n`, now: 1000 + n, id: `old-${n}` }));
    }
    const job = start({ watched: false });
    // Asked without marking it watched (a page asking would be told, not sent a notice).
    await waitFor(() => pendingAutopilotJob(null, 'cast-nora')?.status === 'waiting');
    await waitFor(() => readServerNotices({ owner: null, sinceAt: 0 }).notices.length === 1);
    assert.equal(pendingAutopilotJob(null, 'cast-nora')?.waiting, 'room');
    assert.equal(stored().length, SCRIPTS_PER_CAST);
    const [notice] = readServerNotices({ owner: null, sinceAt: 0 }).notices;
    assert.match(notice!.title, /waiting/);
    assert.match(notice!.body ?? '', /nothing was archived/);
    // A script in use by the page's Scenes doesn't count: room now.
    const later = start({ inUse: ['old-0'] });
    await waitFor(() => getAutopilotJob(later.id)?.status === 'ready');
    // The first, carried on after a script is archived on the page.
    writeSceneScript('global', { ...createScript({ castId: 'cast-nora', source: 'INT. ROOM 1 - DAY\n\nA room.\n', now: 1001, id: 'old-1' })!, archivedAt: Date.now(), updatedAt: Date.now() });
    writeSceneScript('global', { ...createScript({ castId: 'cast-nora', source: 'INT. ROOM 2 - DAY\n\nA room.\n', now: 1002, id: 'old-2' })!, archivedAt: Date.now(), updatedAt: Date.now() });
    carryOnAutopilotJob(job.id);
    await waitFor(() => getAutopilotJob(job.id)?.status === 'ready');
  });

  it('after a restart it carries on from the next scene; a key the page sent is never written', async () => {
    let release: () => void = () => {};
    setAutopilotStepsForTest({
      draft: async scene => {
        drafted.push({ scene: scene.id, adult: false });
        if (drafted.length === 2) await new Promise<void>(resolve => (release = resolve));
        return [shot(scene, 1)];
      },
      read: async () => undefined,
    });
    const job = start();
    await waitFor(() => drafted.length === 2);
    resetAutopilotJobsForTest();
    restartServerJobsForTest();
    release();
    drafted = [];
    setAutopilotStepsForTest({
      draft: async scene => {
        drafted.push({ scene: scene.id, adult: false });
        return [shot(scene, 1)];
      },
      read: async () => undefined,
    });
    assert.equal(resumeAutopilotJobs(), 1);
    await waitFor(() => getAutopilotJob(job.id)?.status === 'ready');
    // Scene 1 was drafted before the restart; scenes 2 and 3 after it.
    assert.equal(drafted.length, 2);
    assert.equal(getAutopilotJob(job.id)?.drafted, 3);

    // With the page's key: it reaches the LLM, but nothing written holds it.
    const keyed = start({ llm: { llmEnabled: true, llmApiKey: 'sk-secret-e2e' } });
    await waitFor(() => getAutopilotJob(keyed.id)?.status === 'ready');
    // Every file the server wrote (the database and its WAL alike).
    for (const name of fs.readdirSync(tempDir, { recursive: true }) as string[]) {
      const file = path.join(tempDir, name);
      if (!fs.statSync(file).isFile()) continue;
      assert.ok(!fs.readFileSync(file).toString('latin1').includes('sk-secret-e2e'), name);
    }
  });

  describe('changed on the page while it plans (#807)', () => {
    const [cafe, harbour, night] = parseScript(SOURCE).scenes as [ScriptScene, ScriptScene, ScriptScene];
    const mine = (scene: ScriptScene) => [{ ...shot(scene, 9), action: 'Mine' }];
    /** A page's edit, saved to the server. */
    const push = (change: Partial<ReturnType<typeof stored>[0]>) => {
      const was = stored()[0]!;
      writeSceneScript('global', { ...was, ...change, updatedAt: Math.max(Date.now(), was.updatedAt) });
    };
    const others = (scene: ScriptScene) =>
      (stored()[0]!.shots ?? []).filter(entry => entry.sceneId !== scene.id);
    const actions = (scene: ScriptScene) =>
      shotsForScene(stored()[0]!.shots, scene.id).map(entry => entry.action);
    /** Runs it, with `act` once while `at` is planned; the job when it has ended. */
    const plan = async (at: ScriptScene, act: () => void | Promise<void>) => {
      setAutopilotStepsForTest({
        draft: async scene => {
          drafted.push({ scene: scene.id, adult: false });
          if (scene.id === at.id) await act();
          return [shot(scene, 1), shot(scene, 2)];
        },
        read: async () => 'NO NOTES',
      });
      const job = start();
      await waitFor(() => getAutopilotJob(job.id)?.status !== 'running');
      return getAutopilotJob(job.id)!;
    };

    it('nothing changed: every plan is put in, and marked as its own', async () => {
      const job = await plan(cafe, () => {});
      const shots = stored()[0]!.shots;
      assert.deepEqual(
        job.plans,
        [cafe, harbour, night].map(scene => shotsMark(shotsForScene(shots, scene.id)))
      );
      assert.equal(job.shots, 6);
    });

    it('shots made in the scene it plans, and in one it has yet to plan, stay', async () => {
      const job = await plan(cafe, () => push({ shots: [...mine(cafe), ...mine(night)] }));
      assert.equal(job.status, 'ready');
      assert.deepEqual(actions(cafe), ['Mine']);
      assert.deepEqual(actions(night), ['Mine']);
      assert.deepEqual(drafted.map(entry => entry.scene), [cafe.id, harbour.id]);
      assert.equal(job.plans?.length, 1);
      assert.equal(job.drafted, 3);
      assert.deepEqual(fallbackLines(job.fallbacks), []);
    });

    it('shots changed in a scene already planned stay', async () => {
      await plan(harbour, () => push({ shots: [...others(cafe), ...mine(cafe)] }));
      assert.deepEqual(actions(cafe), ['Mine']);
      assert.equal(actions(harbour).length, 2);
    });

    it('the text or the heading changed: the old plan isn’t put in, and the page plans it', async () => {
      for (const source of [
        SOURCE.replace('Rough out there.', 'Calm out there.'),
        SOURCE.replace('EXT. HARBOUR', 'EXT. PIER'),
      ]) {
        for (const entry of stored()) removeSceneScript('global', entry.id, Date.now() + 1);
        const job = await plan(harbour, () => push({ source }));
        assert.equal(stored()[0]!.source, source);
        assert.deepEqual(actions(harbour), []);
        assert.deepEqual(
          scenesToRedraft(parseScript(source), job.draftedText).map(scene => scene.from),
          [harbour.from]
        );
      }
    });

    it('the text or the heading changed and put back: the page plans the scene', async () => {
      for (const source of [
        SOURCE.replace('Rough out there.', 'Calm out there.'),
        SOURCE.replace('EXT. HARBOUR', 'EXT. PIER'),
      ]) {
        for (const entry of stored()) removeSceneScript('global', entry.id, Date.now() + 1);
        const job = await plan(harbour, () => push({ source }));
        push({ source: SOURCE });
        assert.deepEqual(
          scenesToRedraft(parseScript(stored()[0]!.source), job.draftedText).map(scene => scene.id),
          [harbour.id]
        );
      }
    });

    it('a plan whose ids another scene’s shots have: every shot is put in', async () => {
      const pier = { ...shot(harbour, 1), sceneId: 'ext-pier-dusk', action: 'Mine' };
      const job = await plan(cafe, () =>
        push({ source: `${SOURCE}\nEXT. PIER - DUSK\n\nNora waits.\n`, shots: [pier] })
      );
      assert.equal(job.status, 'ready');
      const shots = stored()[0]!.shots!;
      assert.equal(shotsForScene(shots, harbour.id).length, 2);
      assert.deepEqual(shotsForScene(shots, 'ext-pier-dusk').map(entry => entry.action), ['Mine']);
      assert.equal(new Set(shots.map(entry => entry.id)).size, shots.length);
      assert.ok(job.plans!.includes(shotsMark(shotsForScene(shots, harbour.id))));
    });

    it('the script deleted: it stays deleted, and the autopilot stops and says so', async () => {
      const job = await plan(cafe, async () => {
        const [script] = stored();
        assert.ok(removeSceneScript('global', script!.id, Math.max(Date.now(), script!.updatedAt)));
        // Later than the deletion, so that writing it would bring it back.
        await new Promise(resolve => setTimeout(resolve, 5));
      });
      assert.equal(stored().length, 0);
      assert.equal(job.status, 'error');
      assert.equal(job.error, 'Its script is gone (deleted?).');
      assert.deepEqual(drafted.map(entry => entry.scene), [cafe.id], 'no scene after it');
      assert.equal(carryOnAutopilotJob(job.id)?.status, 'running');
      await waitFor(() => getAutopilotJob(job.id)?.status === 'error');
      assert.equal(stored().length, 0);
    });
  });

  it('a scene changed at the review point, and a new one, are drafted again; the rest are not', () => {
    const before = parseScript(SOURCE);
    const draftedText = Object.fromEntries(
      before.scenes.map(scene => [scene.id, sceneTextOf(scene)])
    );
    const edited = SOURCE.replace('The boats come in.', 'The boats come in late.') +
      '\nEXT. PIER - NIGHT\n\nShe watches the water.\n';
    const changed = scenesToRedraft(parseScript(edited), draftedText).map(scene => scene.heading);
    assert.deepEqual(changed, ['EXT. HARBOUR - DUSK', 'EXT. PIER - NIGHT']);
  });

  it('says about how long the steps before the run take', () => {
    assert.equal(autopilotMinutesBeforeRun({ scenes: 12, parts: 0, llm: true }), 7);
    assert.equal(autopilotMinutesBeforeRun({ scenes: 40, parts: 2, llm: true }), 24);
    assert.equal(autopilotMinutesBeforeRun({ scenes: 40, parts: 0, llm: false }), 1);
  });
});
