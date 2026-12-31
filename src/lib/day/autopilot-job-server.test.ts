import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { closeStudioDb } from '../sqlite/studio-db';
import { writeKv } from '../sqlite/kv';
import { createScene, sceneCutShots, scriptScenesInOrder, type SavedScene } from './scenes';
import { readSceneScripts, writeSceneScript } from '../sqlite/scene-scripts';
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
import { shotsForScene, type PlannedShot } from './script-shots';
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

  it('a scene’s new shots take no id another scene’s shot has, or a Shot the page saved names', async () => {
    setAutopilotStepsForTest({
      draft: async scene => {
        if (scene.heading.includes('NIGHT')) throw new Error('nothing usable');
        // The café had the harbour's heading when its shots got their ids.
        if (scene.id === 'int-cafe-day') return [{ ...shot(scene, 1), id: 'ext-harbour-dusk~1' }];
        const made = createScene({
          castId: 'cast-nora',
          name: 'Made before',
          slot: { id: 'morning', label: 'Made before', location: 'cafe' } as never,
          fromScript: { scriptId: stored()[0]!.id, sceneId: 'gone', shotId: 'int-cafe-night~1' },
        });
        writeKv('global', 'settings-cache', { tools: { scene: { scenes: [made] } } });
        return [shot(scene, 1), shot(scene, 2)];
      },
      read: async () => undefined,
    });
    const job = start();
    await waitFor(() => getAutopilotJob(job.id)?.status === 'ready');
    const ids = (scene: string) => shotsForScene(stored()[0]!.shots, scene).map(one => one.id);
    assert.deepEqual(ids('int-cafe-day'), ['ext-harbour-dusk~1']);
    assert.equal(ids('ext-harbour-dusk').length, 2);
    assert.ok(ids('int-cafe-night').length >= 1);
    assert.ok(!ids('int-cafe-night').includes('int-cafe-night~1'), ids('int-cafe-night').join(' '));
  });

  it('a scene’s new shots take back what its own Shots name, so those play', async () => {
    let made: SavedScene[] = [];
    setAutopilotStepsForTest({
      draft: async scene => {
        if (scene.id === 'ext-harbour-dusk') {
          made = [1, 2].map(n => ({
            ...createScene({
              castId: 'cast-nora',
              name: `m${n}`,
              id: `m${n}`,
              takes: [{ id: `t${n}`, imageUrl: `/${n}.png`, at: n }],
              fromScript: { scriptId: stored()[0]!.id, sceneId: scene.id, shotId: `${scene.id}~${n}` },
              now: n,
            }),
            keptTakeId: `t${n}`,
          }));
          writeKv('global', 'settings-cache', { tools: { scene: { scenes: made } } });
        }
        return [shot(scene, 1), shot(scene, 2)];
      },
      read: async () => undefined,
    });
    const job = start();
    await waitFor(() => getAutopilotJob(job.id)?.status === 'ready');
    assert.deepEqual(
      sceneCutShots(scriptScenesInOrder(made, stored()[0]!), 'cast-nora', 3, true).map(one => one.key),
      ['m1', 'm2']
    );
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
