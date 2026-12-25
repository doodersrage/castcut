import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { COMFY_PROMPT_LOST_MESSAGE, type ComfyPromptStatus } from '@/lib/comfyui/status';
import { claimJobRequeue, markJobCancelled, markJobSeen } from '@/lib/sqlite/run-watch-jobs';
import { writeSceneRun } from '@/lib/sqlite/scene-runs';
import { closeStudioDb } from '@/lib/sqlite/studio-db';
import { recordSubmittedGraph, readSubmittedGraph } from '@/lib/sqlite/submitted-graphs';
import { requeueLostJob, tickRunWatcher, watchedPromptStatus } from './run-watcher-server';

const COMFY = 'http://comfy.test:8188';

/** A fake ComfyUI: each job's state, settable; and what was submitted to it. */
function fakeComfy() {
  const jobs = new Map<string, ComfyPromptStatus['status']>();
  const submitted: string[] = [];
  let next = 0;
  return {
    jobs,
    submitted,
    status: async (promptId: string): Promise<ComfyPromptStatus> => {
      const state = jobs.get(promptId);
      if (!state) return { promptId, status: 'error', statusMessage: COMFY_PROMPT_LOST_MESSAGE, comfyUrl: COMFY };
      return {
        promptId,
        status: state,
        comfyUrl: COMFY,
        ...(state === 'completed' ? { images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }] } : {}),
      } as ComfyPromptStatus;
    },
    submit: async (graph: Record<string, unknown>): Promise<string | null> => {
      next += 1;
      const id = `q${next}`;
      submitted.push(JSON.stringify(graph));
      jobs.set(id, 'pending');
      return id;
    },
  };
}

describe('the server’s run watch (Phase 3, step 3): close the page, kill ComfyUI, no duplicates', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  const previousComfy = process.env.COMFYUI_API_URL;
  const realFetch = globalThis.fetch;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-watch-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.COMFYUI_API_URL = COMFY;
  });
  afterEach(() => {
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    if (previousComfy === undefined) delete process.env.COMFYUI_API_URL;
    else process.env.COMFYUI_API_URL = previousComfy;
    globalThis.fetch = realFetch;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('lands what finished, queues again what a restart lost — once — and the page sees the new jobs', async () => {
    const handed = { s1: 'p1', s2: 'p2', s3: 'p3', s4: 'p4', s5: 'p5' };
    writeSceneRun('global', {
      id: 'run-1',
      castId: 'mara',
      items: [],
      state: 'handed',
      handOff: { sceneIds: Object.keys(handed), handed },
      updatedAt: Date.now(),
    });
    for (const id of Object.values(handed))
      recordSubmittedGraph({ promptId: id, comfyUrl: COMFY, graph: { '1': { class_type: 'Take', inputs: { id } } } });
    const comfy = fakeComfy();
    const deps = { status: comfy.status, submit: comfy.submit };

    // The page closed; ComfyUI renders p1, has finished p2, holds p3 and p4; p5 it never had.
    comfy.jobs.set('p1', 'running').set('p2', 'completed').set('p3', 'pending').set('p4', 'pending');
    assert.deepEqual(await tickRunWatcher(deps), { watched: 5, landed: 1, requeued: 0 });

    // p4 cancelled from Castcut's Queue.
    markJobCancelled('p4');
    // ComfyUI killed: its queue and history are gone.
    comfy.jobs.clear();
    const after = await tickRunWatcher(deps);
    assert.equal(after.requeued, 2, 'p1 and p3 — not p4 (cancelled), not p5 (never seen)');
    assert.equal(comfy.submitted.length, 2);
    // Each queued again exactly as it was submitted.
    assert.deepEqual(readSubmittedGraph('q1')?.graph, { '1': { class_type: 'Take', inputs: { id: 'p1' } } });

    // Ticks after it: nothing queued twice, even with the new jobs lost too.
    await tickRunWatcher(deps);
    comfy.jobs.clear();
    await tickRunWatcher(deps);
    await tickRunWatcher(deps);
    assert.equal(comfy.submitted.length, 2, 'no duplicates');

    // The page asks about its own ids: p1 answers as q1 (rendering again), p2 as it finished
    // (ComfyUI forgot it; the watch kept it).
    comfy.jobs.set('q1', 'running');
    const p1 = await watchedPromptStatus('p1', undefined, comfy.status);
    assert.deepEqual([p1.promptId, p1.status], ['p1', 'running']);
    const p2 = await watchedPromptStatus('p2', undefined, comfy.status);
    assert.deepEqual([p2.promptId, p2.status, p2.images?.[0]?.filename], ['p2', 'completed', 'p2.png']);
    // q1 finishes: landed, and the page's p1 lands with its picture.
    comfy.jobs.set('q1', 'completed');
    const landed = await tickRunWatcher(deps);
    assert.equal(landed.landed, 1);
    comfy.jobs.delete('q1');
    const p1Done = await watchedPromptStatus('p1', undefined, comfy.status);
    assert.deepEqual([p1Done.promptId, p1Done.status, p1Done.images?.[0]?.filename], ['p1', 'completed', 'q1.png']);
    // p5 (never seen) stays lost as ComfyUI says.
    assert.equal((await watchedPromptStatus('p5', undefined, comfy.status)).statusMessage, COMFY_PROMPT_LOST_MESSAGE);
  });

  it('leaves runs a page renders, and does nothing without server storage', async () => {
    writeSceneRun('global', {
      id: 'run-2',
      castId: 'mara',
      items: [],
      state: 'running',
      handOff: { sceneIds: ['s1'], handed: { s1: 'p1' } },
      updatedAt: Date.now(),
    });
    const comfy = fakeComfy();
    assert.deepEqual(await tickRunWatcher({ status: comfy.status, submit: comfy.submit }), {
      watched: 0,
      landed: 0,
      requeued: 0,
    });
    delete process.env.PROMPT_DATA_DIR;
    assert.deepEqual(await tickRunWatcher({ status: comfy.status, submit: comfy.submit }), {
      watched: 0,
      landed: 0,
      requeued: 0,
    });
  });

  it('a server run’s lost take: sent again once its job is on the list; a failed send can be tried again', async () => {
    recordSubmittedGraph({ promptId: 'srv-1', comfyUrl: COMFY, graph: { '1': { class_type: 'Take', inputs: {} } } });
    // Not on the watch list: nothing to claim.
    assert.equal(await requeueLostJob('srv-1', { runId: 'run-s', sceneId: 's1', scope: 'global' }), null);
    markJobSeen('srv-1', { runId: 'run-s', sceneId: 's1', comfyUrl: COMFY });
    // ComfyUI still starting: the send fails, the claim is let go.
    assert.equal(
      await requeueLostJob('srv-1', { runId: 'run-s', sceneId: 's1', scope: 'global' }, { submit: async () => null }),
      null
    );
    const comfy = fakeComfy();
    const next = await requeueLostJob('srv-1', { runId: 'run-s', sceneId: 's1', scope: 'global' }, { submit: comfy.submit });
    assert.equal(next, 'q1');
    assert.equal(comfy.submitted.length, 1);
    // Once only.
    assert.equal(await requeueLostJob('srv-1', { runId: 'run-s', sceneId: 's1', scope: 'global' }, { submit: comfy.submit }), null);
    // Its status follows the new job.
    comfy.jobs.set('q1', 'completed');
    const status = await watchedPromptStatus('srv-1', undefined, comfy.status);
    assert.equal(status.status, 'completed');
    assert.equal(status.promptId, 'srv-1');
  });

  it('a lost take whose ComfyUI is no longer configured stays lost: nothing sent, nothing claimed', async () => {
    const now = Date.now();
    const comfyUrl = 'http://comfy-before.test:8188';
    recordSubmittedGraph({ promptId: 'old-1', comfyUrl, graph: { '1': { class_type: 'Take', inputs: {} } } });
    markJobSeen('old-1', { runId: 'run-s', sceneId: 's1', comfyUrl }, now);
    const comfy = fakeComfy();
    assert.equal(
      await requeueLostJob('old-1', { runId: 'run-s', sceneId: 's1', scope: 'global' }, { submit: comfy.submit }),
      null
    );
    assert.equal(comfy.submitted.length, 0);
    assert.equal(claimJobRequeue('old-1', now), true, 'still there to claim');
  });

  it('a lost take’s sources are recorded before it is sent again, under the id it is sent with; not recorded, it isn’t sent', async () => {
    const { kvKeyExists } = await import('@/lib/sqlite/kv');
    const { setJobSourcesRecorderForTests } = await import('@/lib/comfyui/graph-job-sources-server');
    // A loader the app can't follow: the output gets its own check, recorded with the job.
    const graph = {
      '1': { class_type: 'LoadImageFromUrl', inputs: { url: 'https://example.invalid/a.png' } },
      '2': { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
    };
    recordSubmittedGraph({ promptId: 'srv-3', comfyUrl: COMFY, graph });
    markJobSeen('srv-3', { runId: 'run-s', sceneId: 's1', comfyUrl: COMFY });
    let sends = 0;
    setJobSourcesRecorderForTests(() => {
      throw new Error('the record store is unavailable');
    });
    const errors = console.error;
    console.error = () => {};
    try {
      const next = await requeueLostJob('srv-3', { runId: 'run-s', sceneId: 's1', scope: 'global' }, {
        submit: async () => {
          sends += 1;
          return 'never';
        },
      });
      assert.equal(next, null);
    } finally {
      setJobSourcesRecorderForTests(null);
      console.error = errors;
    }
    assert.equal(sends, 0, 'not sent');
    assert.equal(claimJobRequeue('srv-3', Date.now()), true, 'the claim was let go');
    const { releaseJobRequeue } = await import('@/lib/sqlite/run-watch-jobs');
    releaseJobRequeue('srv-3');
    // Recorded: sent under that id, its sources already kept when it reaches ComfyUI.
    let keptAtSend: boolean | null = null;
    const next = await requeueLostJob('srv-3', { runId: 'run-s', sceneId: 's1', scope: 'global' }, {
      submit: async (_graph, _url, promptId) => {
        keptAtSend = kvKeyExists('global', `adult-job-sources:${promptId}`);
        return promptId;
      },
    });
    assert.match(next ?? '', /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(keptAtSend, true);
  });

  it('a lost take ComfyUI runs under another id: its sources kept again under it and it is the owners’; not kept, it isn’t', async () => {
    const { kvKeyExists } = await import('@/lib/sqlite/kv');
    const { recordAdultJobSources } = await import('@/lib/sqlite/adult-held');
    const { recordComfyJobOwner, comfyJobOwners } = await import('@/lib/sqlite/comfy-file-owners');
    const { setJobSourcesRecorderForTests } = await import('@/lib/comfyui/graph-job-sources-server');
    const graph = {
      '1': { class_type: 'LoadImageFromUrl', inputs: { url: 'https://example.invalid/a.png' } },
      '2': { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
    };
    for (const [lost, answered, keeps] of [
      ['srv-4', 'old-id-4', true],
      ['srv-5', 'old-id-5', false],
    ] as const) {
      recordSubmittedGraph({ promptId: lost, comfyUrl: COMFY, graph });
      recordComfyJobOwner(lost, 'dave');
      markJobSeen(lost, { runId: 'run-s', sceneId: 's1', comfyUrl: COMFY });
      setJobSourcesRecorderForTests((id, ...rest) => {
        if (!keeps && id === answered) throw new Error('the record store is unavailable');
        return recordAdultJobSources(id, ...rest);
      });
      const errors = console.error;
      console.error = () => {};
      try {
        // A ComfyUI before v0.3.45: ignores the id sent.
        const next = await requeueLostJob(lost, { runId: 'run-s', sceneId: 's1', scope: 'global' }, {
          submit: async () => answered,
        });
        assert.equal(next, answered);
      } finally {
        setJobSourcesRecorderForTests(null);
        console.error = errors;
      }
      assert.equal(kvKeyExists('global', `adult-job-sources:${answered}`), keeps);
      assert.deepEqual(comfyJobOwners(answered), keeps ? ['dave'] : [], `${lost}: owners`);
    }
  });

  it('a lost take is sent to the ComfyUI it was on, without following a redirect', async () => {
    recordSubmittedGraph({ promptId: 'srv-2', comfyUrl: COMFY, graph: { '1': { class_type: 'Take', inputs: {} } } });
    markJobSeen('srv-2', { runId: 'run-s', sceneId: 's1', comfyUrl: COMFY });
    const sent: Array<[string, RequestInit['redirect']]> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      sent.push([String(input), init?.redirect]);
      return Response.json({ prompt_id: 'q-2' });
    }) as typeof fetch;
    assert.equal(await requeueLostJob('srv-2', { runId: 'run-s', sceneId: 's1', scope: 'global' }), 'q-2');
    assert.deepEqual(sent, [[`${COMFY}/prompt`, 'manual']]);
  });

  it('notes once in the run log when a lost take’s ComfyUI address is not configured', async () => {
    const { readSceneRun } = await import('@/lib/sqlite/scene-runs');
    const unconfigured = 'http://10.0.0.99:8188';
    writeSceneRun('global', {
      id: 'run-unconf',
      castId: 'mara',
      items: [],
      state: 'handed',
      handOff: { sceneIds: ['s1'], handed: { s1: 'srv-unconf' } },
      updatedAt: 100,
    });
    recordSubmittedGraph({
      promptId: 'srv-unconf',
      comfyUrl: unconfigured,
      graph: { '1': { class_type: 'Take', inputs: {} } },
    });
    markJobSeen('srv-unconf', { runId: 'run-unconf', sceneId: 's1', comfyUrl: unconfigured });
    let sends = 0;
    const warnings = console.warn;
    console.warn = () => {};
    try {
      const owner = { runId: 'run-unconf', sceneId: 's1', scope: 'global' };
      const deps = {
        submit: async () => {
          sends += 1;
          return 'never';
        },
        now: () => 200,
      };
      assert.equal(await requeueLostJob('srv-unconf', owner, deps), null);
      assert.equal(await requeueLostJob('srv-unconf', owner, deps), null);
    } finally {
      console.warn = warnings;
    }
    assert.equal(sends, 0);
    const run = readSceneRun('global', 'run-unconf') as { log?: Array<{ event?: string; detail?: string }> } | null;
    assert.equal(run?.log?.length, 1);
    assert.equal(run?.log?.[0]?.event, 'failed');
    assert.match(run?.log?.[0]?.detail ?? '', /its ComfyUI address is no longer set in Settings/);
    assert.equal(run?.log?.[0]?.detail?.includes('10.0.0.99'), false);
  });

  it('a watched take whose ComfyUI address is no longer set: said once, not asked, followed again once it is set (#970)', async () => {
    const { readSceneRun } = await import('@/lib/sqlite/scene-runs');
    const { saveEngineAddress } = await import('./engine-addresses');
    const gone = 'http://10.0.0.98:8188';
    const handed = { s1: 'gone-done', s2: 'gone-lost', s3: 'here' };
    writeSceneRun('global', {
      id: 'run-gone',
      castId: 'mara',
      items: [],
      state: 'handed',
      handOff: { sceneIds: Object.keys(handed), handed },
      updatedAt: Date.now(),
    });
    for (const id of Object.values(handed))
      recordSubmittedGraph({
        promptId: id,
        comfyUrl: id === 'here' ? COMFY : gone,
        graph: { '1': { class_type: 'Take', inputs: { id } } },
      });
    markJobSeen('gone-lost', { runId: 'run-gone', sceneId: 's2', comfyUrl: gone });
    const comfy = fakeComfy();
    comfy.jobs.set('gone-done', 'completed').set('here', 'running');
    const asked: string[] = [];
    const deps = {
      status: (id: string) => {
        asked.push(id);
        return comfy.status(id);
      },
      submit: comfy.submit,
    };
    const lines = () =>
      (readSceneRun('global', 'run-gone') as { log?: Array<{ sceneId?: string; detail?: string }> } | null)?.log ?? [];
    const said: string[] = [];
    const warnings = console.warn;
    console.warn = (...args: unknown[]) => void said.push(args.join(' '));
    try {
      await tickRunWatcher(deps);
      await tickRunWatcher(deps);
      assert.deepEqual([...new Set(asked)], ['here'], 'the others go on, and nothing is asked there');
      assert.deepEqual(lines().map(line => line.sceneId), ['s1', 's2'], 'one line a take after two ticks');
      for (const line of lines()) {
        assert.match(line.detail ?? '', /its ComfyUI address is no longer set in Settings/);
        assert.equal(line.detail?.includes('10.0.0.98'), false, 'the address is for the server’s console');
      }
      assert.equal(said.filter(line => line.includes(gone)).length, 2);

      // The page saves its own copy of the run, without the lines: not said again every minute.
      const run = readSceneRun('global', 'run-gone')!;
      writeSceneRun('global', { ...run, log: [], updatedAt: run.updatedAt + 1 });
      await tickRunWatcher(deps);
      assert.equal(lines().length, 0);
    } finally {
      console.warn = warnings;
    }

    saveEngineAddress('comfyui', gone);
    const back = await tickRunWatcher(deps);
    assert.deepEqual([back.landed, back.requeued], [1, 1]);
    assert.equal((await watchedPromptStatus('gone-done', undefined, comfy.status)).status, 'completed');
  });

  /** A handed-off run whose takes were sent to `comfyUrl`. */
  function runOn(scope: string, id: string, comfyUrl: string, takes: string[], label?: string) {
    const handed = Object.fromEntries(takes.map((take, i) => [`s${i + 1}`, take]));
    writeSceneRun(scope, {
      id,
      castId: 'mara',
      ...(label ? { label } : {}),
      items: [],
      state: 'handed',
      handOff: { sceneIds: Object.keys(handed), handed },
      updatedAt: Date.now(),
    });
    for (const take of takes)
      recordSubmittedGraph({
        promptId: take,
        comfyUrl,
        graph: { '1': { class_type: 'Take', inputs: { id: take } } },
      });
  }

  /** The watch's rounds, its console lines dropped. */
  async function rounds(count: number) {
    const warnings = console.warn;
    console.warn = () => {};
    try {
      for (let i = 0; i < count; i += 1) await tickRunWatcher({ status: fakeComfy().status });
    } finally {
      console.warn = warnings;
    }
  }

  it('takes on an address no longer set: one notice a run in the app, for the run’s account, kept when the page saves its copy (#970)', async () => {
    const { readSceneRun } = await import('@/lib/sqlite/scene-runs');
    const { readServerNotices } = await import('@/lib/sqlite/server-notices');
    const gone = 'http://10.0.0.97:8188';
    runOn('global', 'run-note', gone, ['note-1', 'note-2']);
    runOn('user:ann', 'run-ann', gone, ['ann-1', 'ann-2'], 'Harbour, night');
    const titles = (owner: string | null) =>
      readServerNotices({ owner, sinceAt: 0 }).notices.map(notice => notice.title);
    const global = ['Some takes of this run aren’t followed: their ComfyUI address is no longer set in Settings.'];
    const anns = ['Some takes of the run “Harbour, night” aren’t followed: their ComfyUI address is no longer set in Settings.'];
    await rounds(2);
    assert.deepEqual(titles(null), global, 'one for two takes and two rounds');
    assert.deepEqual(titles('ann'), anns, 'the account’s own');
    assert.deepEqual(titles('ben'), [], 'no other account’s');
    const shown = JSON.stringify(readServerNotices({ owner: 'ann', sinceAt: 0 }).notices);
    assert.equal(shown.includes('10.0.0.97'), false, 'the address is for the server’s console');

    // The page saves its own copy of each run, without the lines.
    for (const [scope, id] of [
      ['global', 'run-note'],
      ['user:ann', 'run-ann'],
    ] as const) {
      const run = readSceneRun(scope, id)!;
      writeSceneRun(scope, { ...run, log: [], updatedAt: run.updatedAt + 1 });
    }
    await rounds(1);
    assert.deepEqual(titles(null), global);
    assert.deepEqual(titles('ann'), anns);
  });

  it('the saved address list can’t be read: said as that, without advice to add the address, once a take and reason (#970)', async () => {
    const { readSceneRun } = await import('@/lib/sqlite/scene-runs');
    const { readServerNotices } = await import('@/lib/sqlite/server-notices');
    const { getStudioDb } = await import('@/lib/sqlite/studio-db');
    const { saveEngineAddress } = await import('./engine-addresses');
    const gone = 'http://10.0.0.96:8188';
    const lines = (id: string) =>
      ((readSceneRun('global', id) as { log?: Array<{ detail?: string }> } | null)?.log ?? []).map(
        line => line.detail ?? ''
      );
    const notices = () => readServerNotices({ owner: null, sinceAt: 0 }).notices;
    runOn('global', 'run-first', gone, ['first-1']);
    await rounds(2);
    assert.equal(lines('run-first').length, 1);

    // Then the list is there but damaged: another reason for the same take, said once too.
    saveEngineAddress('comfyui', gone);
    getStudioDb()
      .prepare("UPDATE kv SET json = ? WHERE scope = 'global' AND key = 'engine-addresses'")
      .run(`{"comfyui":["${gone}"`);
    runOn('global', 'run-second', gone, ['second-1', 'second-2']);
    await rounds(2);
    const [unset, ...unreadable] = [...lines('run-first'), ...lines('run-second')];
    assert.match(unset ?? '', /no longer set in Settings/);
    assert.equal(unreadable.length, 3, 'one a take');
    const said = [...unreadable, ...notices().slice(1).map(({ title, body }) => `${title} ${body}`)];
    for (const text of said) {
      assert.match(text, /the saved engine addresses can’t be read/);
      assert.doesNotMatch(text, /no longer set|add it|backup/i);
    }
    assert.match(notices()[1]?.body ?? '', /^Set the address where Castcut is started \(COMFYUI_API_URL or COMFYUI_POOL\)/);
    assert.deepEqual(
      notices().map(notice => /can’t be read/.test(notice.title)),
      [false, true, true],
      'one a run and reason'
    );
  });
});
