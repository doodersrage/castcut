/**
 * A take a run queued again, because ComfyUI restarted while the run was paused (#750). The run
 * lands it under the id it was first sent with, so everything that asks about that id is answered
 * by the job it is now: /api/comfyui/jobs, which the Gallery asks first, like /status. Before, the
 * take landed on its Shot while its Gallery entry said "Job not found", with no picture and no
 * kept copy. The real routes, Gallery and poll, with a stand-in ComfyUI.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const COMFY = 'http://127.0.0.1:27188';
const saved = { ...process.env };
const realFetch = globalThis.fetch;

type Mods = {
  db: typeof import('../sqlite/studio-db');
  graphs: typeof import('../sqlite/submitted-graphs');
  jobs: typeof import('../sqlite/run-watch-jobs');
  owners: typeof import('../sqlite/comfy-file-owners');
  watcher: typeof import('../server/run-watcher-server');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  jobsRoute: typeof import('../../app/api/comfyui/jobs/route');
  statusRoute: typeof import('../../app/api/comfyui/status/route');
};
let m: Mods;
let dir = '';
/** What ComfyUI has: prompt id → its picture's name. A restart empties it. */
const comfy = new Map<string, string>();
/** Copies asked for (the Gallery's kept copy of a landed picture). */
const copied: string[] = [];

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    graphs: await import('../sqlite/submitted-graphs'),
    jobs: await import('../sqlite/run-watch-jobs'),
    owners: await import('../sqlite/comfy-file-owners'),
    watcher: await import('../server/run-watcher-server'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    jobsRoute: await import('../../app/api/comfyui/jobs/route'),
    statusRoute: await import('../../app/api/comfyui/status/route'),
  };
});

/** ComfyUI's own answers, and the app's routes for what the page asks. */
async function answer(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input instanceof Request ? input.url : input), 'http://localhost');
  if (url.pathname === '/api/comfyui/jobs') return m.jobsRoute.GET(new Request(url));
  if (url.pathname === '/api/comfyui/status') return m.statusRoute.GET(new Request(url));
  if (url.pathname === '/api/gallery/media/persist') {
    copied.push(String(init?.body ?? ''));
    return Response.json({ path: '/kept/thumb.webp', originalPath: '/kept/original.png' });
  }
  if (url.origin !== COMFY) return new Response(null, { status: 404 });
  if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
  const id = /^\/history\/(.+)$/.exec(url.pathname)?.[1];
  if (!id) return new Response(null, { status: 404 });
  const filename = comfy.get(id);
  return Response.json(
    filename
      ? {
          [id]: {
            status: { status_str: 'success', completed: true, messages: [] },
            outputs: { '9': { images: [{ filename, subfolder: '', type: 'output' }] } },
          },
        }
      : {}
  );
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-requeued-'));
  process.env.PROMPT_DATA_DIR = dir;
  process.env.COMFYUI_API_URL = COMFY;
  process.env.PROMPT_AUTH_ENABLED = 'false';
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  comfy.clear();
  copied.length = 0;
  globalThis.fetch = answer as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  m.db.closeStudioDb();
  fs.rmSync(dir, { recursive: true, force: true });
});
after(() => {
  process.env = saved;
});

/** `first` was sent, ComfyUI lost it, and the run queued it again and it finished. */
async function lostAndQueuedAgain(first: string, owner?: string): Promise<string> {
  m.graphs.recordSubmittedGraph({
    promptId: first,
    comfyUrl: COMFY,
    graph: { '1': { class_type: 'Take', inputs: {} } },
  });
  if (owner) m.owners.recordComfyJobOwner(first, owner);
  m.jobs.markJobSeen(first, { runId: 'run-1', sceneId: 's1', comfyUrl: COMFY });
  const again = await m.watcher.requeueLostJob(
    first,
    { runId: 'run-1', sceneId: 's1', scope: owner ? `user:${owner}` : 'global' },
    { submit: async (_graph, _url, id) => id ?? null }
  );
  assert.ok(again && again !== first);
  comfy.set(again, `${first}_again.png`);
  return again;
}
const jobs = async (id: string, headers?: Record<string, string>) =>
  m.jobsRoute.GET(new Request(`http://localhost/api/comfyui/jobs?promptId=${id}`, { headers }));
const statusOf = async (id: string) =>
  ((await (await jobs(id)).json()) as { status: import('./status').ComfyPromptStatus }).status;

describe('a take queued again after ComfyUI lost it (#750)', () => {
  it('its first id is answered by the job it is now', async () => {
    await lostAndQueuedAgain('take-1');
    const status = await statusOf('take-1');
    assert.equal(status.status, 'completed', status.statusMessage);
    assert.equal(status.promptId, 'take-1');
    assert.deepEqual(
      status.images?.map(image => image.filename),
      ['take-1_again.png']
    );
  });

  it('landed, then forgotten by ComfyUI too: answered from what the run kept', async () => {
    await lostAndQueuedAgain('take-2');
    // As a run records it: under the id it waits for.
    m.jobs.markJobLanded('take-2', await m.watcher.watchedPromptStatus('take-2'));
    comfy.clear();
    assert.equal((await statusOf('take-2')).status, 'completed');
  });

  it('a job ComfyUI lost that wasn’t queued again is still not found', async () => {
    const status = await statusOf('take-gone');
    assert.equal(status.status, 'error');
    assert.match(status.statusMessage ?? '', /^Job not found/);
  });

  it('with sign-in on it, and its picture, stay its owner’s', async () => {
    process.env.PROMPT_AUTH_ENABLED = 'true';
    m.auth.invalidateAuthStoreCache();
    const [, alice, bob] = ['admin', 'alice', 'bob'].map(name => {
      const user = m.auth.upsertUser({
        id: name,
        username: name,
        password: `${name}-password-long-enough`,
        role: name === 'admin' ? 'admin' : 'user',
        groupIds: [],
        blockedFeatures: [],
        enabled: true,
      });
      const token = m.session.createSessionToken({
        userId: user.id,
        username: user.username,
        role: user.role,
      });
      return { cookie: `${m.session.SESSION_COOKIE_NAME}=${token}` };
    });
    await lostAndQueuedAgain('take-3', 'alice');
    assert.equal((await jobs('take-3', bob)).status, 404);
    const own = (await (await jobs('take-3', alice)).json()) as { status: { status: string } };
    assert.equal(own.status.status, 'completed');
    assert.deepEqual(
      m.owners
        .comfyFileOwners({ filename: 'take-3_again.png', subfolder: '', type: 'output' })
        .map(row => row.owner),
      ['alice']
    );
  });

  it('its Gallery entry gets its picture and a kept copy, like any other take', async t => {
    await lostAndQueuedAgain('take-4');
    await lostAndQueuedAgain('take-5');
    const { installSyncTestBrowser } = await import('../storage/sync-test-browser');
    const page = installSyncTestBrowser();
    t.after(() => page.restore());
    globalThis.fetch = answer as typeof fetch;
    const { applyServerRunTakes } = await import('../day/run-patches-client');
    const { loadComfyGallery } = await import('../gallery/comfyui-gallery');
    const { cancelComfyGalleryJobPoll } = await import('../gallery/comfyui-gallery-client');
    const take = {
      sceneId: 's1',
      status: 'completed' as const,
      comfyUrl: COMFY,
      prompt: 'A woman in a grey coat reads a letter at the kitchen table',
    };
    t.after(() => ['take-4', 'take-5'].forEach(id => cancelComfyGalleryJobPoll(id)));
    await applyServerRunTakes(
      [
        { ...take, promptId: 'take-4', adultCheck: { state: 'passed' } },
        // The same picture check as a new take's, before it is copied.
        { ...take, promptId: 'take-5' },
      ],
      undefined,
      {}
    );
    const entry = (id: string) => loadComfyGallery().find(item => item.promptId === id);
    const settled = () =>
      entry('take-4')?.status === 'error' ||
      (entry('take-4')?.durableOriginalPath && entry('take-5')?.status === 'completed');
    const until = Date.now() + 15_000;
    while (Date.now() < until && !settled()) await new Promise(resolve => setTimeout(resolve, 50));
    for (const id of ['take-4', 'take-5']) {
      assert.equal(entry(id)?.status, 'completed', entry(id)?.statusMessage);
      assert.equal(entry(id)?.images?.[0]?.filename, `${id}_again.png`);
    }
    assert.equal(entry('take-4')?.durableOriginalPath, '/kept/original.png');
    assert.equal(entry('take-5')?.adultCheck?.state, 'pending');
    assert.equal(entry('take-5')?.durableOriginalPath, undefined);
    assert.equal(copied.length, 1);
  });

  it('an entry already on “Job not found” gets its picture at the app’s next look at lost jobs', async t => {
    await lostAndQueuedAgain('take-6');
    const { installSyncTestBrowser } = await import('../storage/sync-test-browser');
    const page = installSyncTestBrowser();
    t.after(() => page.restore());
    globalThis.fetch = answer as typeof fetch;
    const gallery = await import('../gallery/comfyui-gallery');
    const client = await import('../gallery/comfyui-gallery-client');
    const { recoverStalledGalleryJobs } = await import('../gallery/stalled-recovery');
    client.registerComfyGalleryJob({ promptId: 'take-6', prompt: 'x', tool: 'day', comfyUrl: COMFY });
    gallery.updateComfyGalleryByPromptId('take-6', {
      status: 'error',
      statusMessage: 'Job not found — ComfyUI no longer has it',
    });
    const entry = () => gallery.loadComfyGallery().find(item => item.promptId === 'take-6');
    const { found } = await recoverStalledGalleryJobs({
      ready: async () => {},
      landed: () => new Set(['take-6']),
      // Weeks old: its Shot has the take, so it is still asked about.
      gallery: () =>
        gallery
          .loadComfyGallery()
          .filter(item => item.promptId === 'take-6')
          .map(item => ({ ...item, queuedAt: Date.now() - 40 * 24 * 60 * 60 * 1000 })),
      fetchStatus: item =>
        client.fetchComfyJobStatus(item.promptId, item.comfyUrl) as Promise<{
          status: string;
          images?: unknown[];
        } | null>,
      markRunning: id => void gallery.updateComfyGalleryByPromptId(id, { status: 'running' }),
      poll: (id, comfyUrl) => void client.pollComfyGalleryJob(id, undefined, { comfyUrl }),
    });
    assert.equal(found, 1);
    const until = Date.now() + 10_000;
    while (Date.now() < until && entry()?.status !== 'completed')
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(entry()?.images?.[0]?.filename, 'take-6_again.png');
    // The same picture check as a new take's, before it is copied.
    assert.equal(entry()?.adultCheck?.state, 'pending');
    assert.equal(copied.length, 0);
    gallery.setGalleryAdultCheck('take-6', { state: 'passed' });
    client.shareGalleryEntryAfterPictureCheck(entry()!);
    while (Date.now() < until && !entry()?.durableOriginalPath)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(entry()?.durableOriginalPath, '/kept/original.png');
    assert.doesNotMatch(entry()?.statusMessage ?? '', /not found/i);
  });
});
