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

const LOST = 'Job not found — ComfyUI no longer has it';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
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
  viewRoute: typeof import('../../app/api/comfyui/view/route');
  inputs: typeof import('./input-store-server');
};
let m: Mods;
let dir = '';
/** What ComfyUI has: prompt id → its picture's name. A restart empties it. */
const comfy = new Map<string, string>();
/** Pictures deleted from ComfyUI's folder. */
const deleted = new Set<string>();
/** When a job finished, and when a file was last changed, if not then (null: ComfyUI doesn't say). */
const FINISHED = Date.UTC(2026, 9, 1, 12, 0, 0);
/** How long a job ran: it started within a second, not on one. */
const RUN_MS = 89_400;
/** Jobs ComfyUI doesn't give a start for. */
const noStart = new Set<string>();
const DAY_MS = 24 * 60 * 60 * 1000;
const finished = new Map<string, number | null>();
const changedAt = new Map<string, number | null>();
/** The "jobs finished" emails asked for. */
const emails: Array<{ lastPrompt?: string }> = [];
/** Every request made, as method and path. */
const requests: string[] = [];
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
    viewRoute: await import('../../app/api/comfyui/view/route'),
    inputs: await import('./input-store-server'),
  };
});

/** ComfyUI's own answers, and the app's routes for what the page asks. */
async function answer(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input instanceof Request ? input.url : input), 'http://localhost');
  requests.push(`${init?.method ?? 'GET'} ${url.pathname}`);
  if (url.pathname === '/api/comfyui/jobs') return m.jobsRoute.GET(new Request(url));
  if (url.pathname === '/api/comfyui/status') return m.statusRoute.GET(new Request(url));
  if (url.pathname === '/api/comfyui/view') return m.viewRoute.GET(new Request(url));
  if (url.pathname === '/api/email/jobs-completed') {
    emails.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  }
  if (url.pathname === '/api/gallery/media/persist') {
    copied.push(String(init?.body ?? ''));
    return Response.json({ path: '/kept/thumb.webp', originalPath: '/kept/original.png' });
  }
  if (url.origin !== COMFY) return new Response(null, { status: 404 });
  if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
  if (url.pathname === '/view') {
    const name = url.searchParams.get('filename') ?? '';
    if (deleted.has(name)) return new Response(null, { status: 404 });
    const changed = changedAt.has(name) ? changedAt.get(name) : FINISHED - 1000;
    return new Response(init?.method === 'HEAD' ? null : PNG, {
      headers: {
        'content-type': 'image/png',
        ...(changed ? { 'last-modified': new Date(changed).toUTCString() } : {}),
      },
    });
  }
  const id = /^\/history\/(.+)$/.exec(url.pathname)?.[1];
  if (!id) return new Response(null, { status: 404 });
  const filename = comfy.get(id);
  const end = finished.has(id) ? finished.get(id) : FINISHED;
  const messages = end
    ? [
        ...(noStart.has(id) ? [] : [['execution_start', { timestamp: end - RUN_MS }]]),
        ['execution_success', { timestamp: end }],
      ]
    : [];
  return Response.json(
    filename
      ? {
          [id]: {
            status: { status_str: 'success', completed: true, messages },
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
  deleted.clear();
  copied.length = 0;
  finished.clear();
  noStart.clear();
  changedAt.clear();
  requests.length = 0;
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

  /**
   * An entry on "Job not found", 40 days old unless `queuedAt` says, its Shot's take landed; the
   * app looks at lost jobs, with its own Gallery, routes and poll. `meanwhile` runs while the
   * entry's picture is looked at.
   */
  async function lookAgainAt(
    id: string,
    t: { after: (run: () => void) => void },
    options: {
      queuedAt?: number;
      entry?: Partial<import('../gallery/comfyui-gallery').ComfyGalleryEntry>;
      meanwhile?: () => void;
      before?: () => Promise<void>;
      /** Runs on the failed entry, before lost jobs are looked at. */
      failed?: () => Promise<void>;
    } = {}
  ) {
    const { installSyncTestBrowser } = await import('../storage/sync-test-browser');
    const page = installSyncTestBrowser();
    t.after(() => page.restore());
    globalThis.fetch = answer as typeof fetch;
    const gallery = await import('../gallery/comfyui-gallery');
    const client = await import('../gallery/comfyui-gallery-client');
    const { realDeps, recoverStalledGalleryJobs } = await import('../gallery/stalled-recovery');
    await options.before?.();
    client.registerComfyGalleryJob({ promptId: id, prompt: 'x', tool: 'day', comfyUrl: COMFY });
    gallery.saveComfyGallery(
      gallery.loadComfyGallery().map(item =>
        item.promptId === id
          ? {
              ...item,
              status: 'error' as const,
              statusMessage: LOST,
              queuedAt: options.queuedAt ?? Date.now() - 40 * DAY_MS,
              // As a job given up on is saved: finished when it was given up on.
              completedAt: Date.now(),
              renderDurationMs: 40 * DAY_MS,
              ...options.entry,
            }
          : item
      )
    );
    await options.failed?.();
    requests.length = 0;
    const real = await realDeps();
    const { found } = await recoverStalledGalleryJobs({
      ...real,
      ready: async () => {},
      landed: () => new Set([id]),
      canShow: async (item, status) => {
        const shown = await real.canShow!(item, status);
        options.meanwhile?.();
        return shown;
      },
    });
    const entry = () => gallery.loadComfyGallery().find(item => item.promptId === id);
    const until = async (done: () => unknown) => {
      const end = Date.now() + 10_000;
      while (Date.now() < end && !done()) await new Promise(resolve => setTimeout(resolve, 50));
    };
    return { found, entry, until, gallery, client };
  }
  type Looked = Awaited<ReturnType<typeof lookAgainAt>>;
  const asItWas = ({ found, entry }: Looked) => {
    assert.equal(found, 0);
    assert.equal(entry()?.status, 'error');
    assert.equal(entry()?.statusMessage, LOST);
    assert.equal(entry()?.images?.length ?? 0, 0);
    assert.equal(copied.length, 0);
  };

  it('an entry already on “Job not found” gets its picture at the app’s next look at lost jobs', async t => {
    await lostAndQueuedAgain('take-6');
    const { found, entry, until, gallery, client } = await lookAgainAt('take-6', t);
    assert.equal(found, 1);
    await until(() => entry()?.status === 'completed');
    assert.equal(entry()?.images?.[0]?.filename, 'take-6_again.png');
    // The same picture check as a new take's, before it is copied.
    assert.equal(entry()?.adultCheck?.state, 'pending');
    assert.equal(copied.length, 0);
    gallery.setGalleryAdultCheck('take-6', { state: 'passed' });
    client.shareGalleryEntryAfterPictureCheck(entry()!);
    await until(() => entry()?.durableOriginalPath);
    assert.equal(entry()?.durableOriginalPath, '/kept/original.png');
    assert.doesNotMatch(entry()?.statusMessage ?? '', /not found/i);
  });

  it('one whose failed entry was looked at before is read like a new take, old or recent', async t => {
    for (const [id, queuedAt] of [
      ['take-24', undefined],
      ['take-25', Date.now() - 60_000],
    ] as const) {
      await lostAndQueuedAgain(id);
      const { found, entry, until } = await lookAgainAt(id, t, {
        queuedAt,
        failed: async () => {
          const { runPictureCheckOnce } = await import('../gallery/picture-check');
          const { loadComfyGallery, releaseGalleryPictureHold } =
            await import('../gallery/comfyui-gallery');
          const result = await runPictureCheckOnce(
            {
              entries: () => loadComfyGallery().filter(item => item.promptId === id),
              refs: () => [],
              classify: async () => assert.fail('nothing to read yet'),
              release: (item, how) => void releaseGalleryPictureHold(item.id, how),
              mark: () => assert.fail('nothing to mark yet'),
            },
            new Set()
          );
          assert.equal(result.status, 'released');
        },
      });
      assert.equal(found, 1);
      await until(() => entry()?.status === 'completed');
      assert.equal(entry()?.images?.length, 1);
      assert.equal(entry()?.adultCheck?.state, 'pending');
      assert.equal(copied.length, 0);
    }
  });

  it('its picture gone from ComfyUI’s folder: the entry stays as it is, the app’s copy or not', async t => {
    await lostAndQueuedAgain('take-7');
    deleted.add('take-7_again.png');
    asItWas(await lookAgainAt('take-7', t));
    // The app's copy is kept by name: it can't be told which job it came from.
    await lostAndQueuedAgain('take-8');
    deleted.add('take-8_again.png');
    const copy = { filename: 'take-8_again.png', subfolder: '', type: 'output' };
    assert.ok(m.inputs.keepComfyInputCopy(copy, new Uint8Array(PNG)));
    asItWas(await lookAgainAt('take-8', t));
  });

  it('its file’s name given out again, or no telling: the entry stays as it is', async t => {
    // Changed after the job finished: another job's picture under the same name.
    await lostAndQueuedAgain('take-9');
    changedAt.set('take-9_again.png', FINISHED + 60_000);
    asItWas(await lookAgainAt('take-9', t));
    // Changed before it started: put there from a backup or another folder.
    for (const [id, changed] of [
      ['take-19', FINISHED - 365 * DAY_MS],
      ['take-20', FINISHED - 91_000],
    ] as const) {
      await lostAndQueuedAgain(id);
      changedAt.set(`${id}_again.png`, changed);
      asItWas(await lookAgainAt(id, t));
    }
    // ComfyUI doesn't say when the file was changed.
    await lostAndQueuedAgain('take-10');
    changedAt.set('take-10_again.png', null);
    asItWas(await lookAgainAt('take-10', t));
    // Or when the job started.
    noStart.add(await lostAndQueuedAgain('take-21'));
    asItWas(await lookAgainAt('take-21', t));
    // Or when it finished.
    const again = await lostAndQueuedAgain('take-11');
    finished.set(again, null);
    asItWas(await lookAgainAt('take-11', t));
  });

  it('its file changed in the second the job started, or the one it finished: its own', async t => {
    // A file's time is given in whole seconds: 600 ms into a second reads as before the start.
    for (const [id, changed] of [
      ['take-22', FINISHED - 90_000],
      ['take-23', FINISHED],
    ] as const) {
      await lostAndQueuedAgain(id);
      changedAt.set(`${id}_again.png`, changed);
      const looked = await lookAgainAt(id, t);
      assert.equal(looked.found, 1);
      await looked.until(() => looked.entry()?.status === 'completed');
      assert.equal(looked.entry()?.images?.[0]?.filename, `${id}_again.png`);
    }
  });

  it('ComfyUI rounds a file’s time up to the second: its own, and one a second later isn’t', async t => {
    const end = FINISHED + 300;
    const again = await lostAndQueuedAgain('take-26');
    finished.set(again, end);
    changedAt.set('take-26_again.png', FINISHED + 1000);
    const own = await lookAgainAt('take-26', t);
    assert.equal(own.found, 1);
    await own.until(() => own.entry()?.status === 'completed');
    assert.equal(own.entry()?.images?.[0]?.filename, 'take-26_again.png');

    finished.set(await lostAndQueuedAgain('take-27'), end);
    changedAt.set('take-27_again.png', FINISHED + 2000);
    asItWas(await lookAgainAt('take-27', t));
  });

  it('the same once ComfyUI has forgotten the job: the finish the run kept is what counts', async t => {
    for (const [id, changed] of [
      ['take-12', FINISHED + 60_000],
      ['take-13', FINISHED - 5_000],
    ] as const) {
      await lostAndQueuedAgain(id);
      m.jobs.markJobLanded(id, await m.watcher.watchedPromptStatus(id));
      comfy.clear();
      changedAt.set(`${id}_again.png`, changed);
      const looked = await lookAgainAt(id, t);
      if (changed > FINISHED) {
        asItWas(looked);
        continue;
      }
      assert.equal(looked.found, 1);
      await looked.until(() => looked.entry()?.status === 'completed');
      assert.equal(looked.entry()?.images?.[0]?.filename, 'take-13_again.png');
    }
  });

  it('its entry changed while its picture was looked at: left alone', async t => {
    const gallery = await import('../gallery/comfyui-gallery');
    const other = [{ filename: 'other.png', subfolder: '', type: 'output' }];
    await lostAndQueuedAgain('take-14');
    const landed = await lookAgainAt('take-14', t, {
      meanwhile: () =>
        void gallery.updateComfyGalleryByPromptId('take-14', {
          status: 'completed',
          statusMessage: 'completed',
          images: other,
        }),
    });
    assert.equal(landed.found, 0);
    assert.equal(landed.entry()?.status, 'completed');
    assert.equal(landed.entry()?.images?.[0]?.filename, 'other.png');

    await lostAndQueuedAgain('take-15');
    const cancelled = await lookAgainAt('take-15', t, {
      meanwhile: () =>
        void gallery.updateComfyGalleryByPromptId('take-15', { statusMessage: 'Cancelled' }),
    });
    assert.equal(cancelled.found, 0);
    assert.equal(cancelled.entry()?.statusMessage, 'Cancelled');

    await lostAndQueuedAgain('take-16');
    const deletedEntry = await lookAgainAt('take-16', t, {
      meanwhile: () =>
        gallery.saveComfyGallery(
          gallery.loadComfyGallery().filter(item => item.promptId !== 'take-16')
        ),
    });
    assert.equal(deletedEntry.found, 0);
    assert.equal(deletedEntry.entry(), undefined);
  });

  it('an old one isn’t announced as just finished; one from today is', async t => {
    const gallery = await import('../gallery/comfyui-gallery');
    const hooked: string[] = [];
    gallery.registerJobCompletedHook(entry => void hooked.push(entry.promptId));
    const told: string[] = [];
    const before = async () => {
      const { saveWebhookSettings, loadWebhookSettings } =
        await import('../settings/webhook-settings');
      saveWebhookSettings({ ...loadWebhookSettings(), enabled: true, url: 'http://hook.test/' });
      const settings = await import('../settings/cache');
      const cache = settings.loadSettingsCache();
      settings.saveSettingsCache({ ...cache, shared: { ...cache.shared, freeVramAfterMax: true } });
      const { loadComfyUiSettings, saveComfyUiSettings } = await import('./settings');
      saveComfyUiSettings({ ...loadComfyUiSettings(), notifyOnComplete: true });
      class Notice {
        static permission = 'granted';
        constructor(title: string) {
          told.push(title);
        }
      }
      Object.assign(globalThis, { Notification: Notice });
      Object.assign(window, { Notification: Notice });
    };
    t.after(() => void Reflect.deleteProperty(globalThis, 'Notification'));
    const landed = async (id: string, queuedAt?: number) => {
      await lostAndQueuedAgain(id);
      told.length = 0;
      hooked.length = 0;
      const givenUpAt = Date.now();
      const looked = await lookAgainAt(id, t, {
        before,
        queuedAt,
        entry: {
 prompt: id, completedAt: givenUpAt, queueQualityProfile: 'max', adultCheck: { state: 'passed', at: 1 } },
      });
      await looked.until(() => looked.entry()?.durableOriginalPath);
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(looked.entry()?.status, 'completed');
      const sent = ['/api/webhooks/dispatch', '/api/comfyui/free'].filter(path =>
        requests.includes(`POST ${path}`)
      );
      return { entry: looked.entry()!, givenUpAt, announced: [...sent, ...told, ...hooked] };
    };

    const today = await landed('take-17', Date.now() - 60_000);
    assert.deepEqual(today.announced, [
      '/api/webhooks/dispatch',
      '/api/comfyui/free',
      'ComfyUI job completed',
      'take-17',
    ]);
    const old = await landed('take-18');
    assert.deepEqual(old.announced, []);
    // Not before the time it was given up on: the server and other browsers hold it as lost under
    // that time, and the later one stays.
    assert.ok(old.entry.completedAt! > FINISHED);
    const { mergeGalleryWithServer } = await import('../gallery/server-sync');
    const lost = {
      ...old.entry,
      status: 'error' as const,
      statusMessage: LOST,
      images: [],
      completedAt: old.givenUpAt,
    };
    const [merged] = mergeGalleryWithServer([old.entry], [lost]).merged;
    assert.equal(merged?.status, 'completed');
    assert.equal(merged?.images?.length, 1);
    assert.equal(old.entry.renderDurationMs, RUN_MS);
    // One email for what landed, once it is quiet: the old one isn't in it. (An earlier test's
    // may come first, with no prompt in it.)
    const named = () => emails.map(email => email.lastPrompt).filter(Boolean);
    const end = Date.now() + 12_000;
    while (Date.now() < end && !named().length) await new Promise(r => setTimeout(r, 100));
    assert.deepEqual(named(), ['take-17']);
  });
});
