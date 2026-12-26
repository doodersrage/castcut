/**
 * Cut's queued renders and line reads run for the account that lined them up. The real
 * queue, encode and routes over a stand-in ComfyUI; made-up clips only.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { COMFY, comfyFiles, setUpExits, userOf, view } from '../adult/copies-of-held-harness';

/** Next's own headers(), in the stores its route module runs a handler in (app-route/module.js). */
const need = createRequire(import.meta.url);
need('next/dist/server/node-environment-baseline');
const { workAsyncStorage } = need('next/dist/server/app-render/work-async-storage.external');
const { workUnitAsyncStorage } = need(
  'next/dist/server/app-render/work-unit-async-storage.external'
);
const { createRequestStoreForAPI } = need('next/dist/server/async-storage/request-store');
const { NextRequest } = need('next/server');

setUpExits();

const load = async () => ({
  db: await import('../sqlite/studio-db'),
  owners: await import('../sqlite/comfy-file-owners'),
  notices: await import('../sqlite/server-notices'),
  serverJobs: await import('../sqlite/server-jobs'),
  auth: await import('../auth/store'),
  runOwner: await import('../auth/run-owner-server'),
  session: await import('../auth/session'),
  untraced: await import('../adult/untraced-file-check-server'),
  context: await import('../comfyui/file-owner-server'),
  queue: await import('./cut-render-queue-server'),
  lines: await import('./line-read-job-server'),
  view: await import('../../app/api/comfyui/view/route'),
  jobs: await import('../../app/api/comfyui/jobs/route'),
  renders: await import('../../app/api/cut/renders/route'),
  readLines: await import('../../app/api/film/read-lines/job/route'),
});
let m: Awaited<ReturnType<typeof load>>;

type Account = { id: string | null; cookie: string };
const LOCAL: Account = { id: null, cookie: '' };
function account(id: string, role: 'user' | 'admin' = 'user', enabled = true): Account {
  m.auth.upsertUser({
    id,
    username: id,
    password: `${id}-password-long-enough`,
    role,
    groupIds: [],
    blockedFeatures: [],
    enabled,
  });
  const token = m.session.createSessionToken({ userId: id, username: id, role });
  return { id, cookie: `prompt-studio-session=${token}` };
}
/** `fn` while a request of theirs is being answered. */
function as<T>(who: Account, fn: () => T): T {
  const incoming = new NextRequest('http://castcut.test/', { headers: { cookie: who.cookie } });
  const store = createRequestStoreForAPI(
    incoming,
    incoming.nextUrl,
    undefined,
    undefined,
    undefined,
    undefined
  );
  return workUnitAsyncStorage.run(store, () =>
    workAsyncStorage.run({ route: '/api/x' }, fn)
  ) as T;
}
const ask = (who: Account, url: string, body?: unknown) =>
  new Request(`http://castcut.test${url}`, {
    headers: { cookie: who.cookie, 'content-type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });

/** A 1.5 s clip at 12 frames a second: one that Smooth motion works on. */
const clips = new Map<string, Buffer>();
function clip(colour: string): Buffer {
  const made = clips.get(colour);
  if (made) return made;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-render-owner-'));
  const file = path.join(dir, 'clip.mp4');
  const source = `color=${colour}:s=320x192:r=12:d=1.5`;
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', source, '-pix_fmt', 'yuv420p', file]);
  const bytes = fs.readFileSync(file);
  fs.rmSync(dir, { recursive: true, force: true });
  clips.set(colour, bytes);
  return bytes;
}

/** The smoothing jobs the stand-in ComfyUI was sent: its id, the file it loads, the file it made. */
type Smoothing = { id: string; from: string; out: string };
let smoothings: Smoothing[] = [];
/** Every upload and job it was sent. */
let sent: string[] = [];
/** Asked while a job is on ComfyUI. */
let during: (() => Promise<void>) | null = null;

const holder = globalThis as { __castcutCutRenders?: { close: () => void } };

beforeEach(async () => {
  m = await load();
  holder.__castcutCutRenders?.close();
  delete holder.__castcutCutRenders;
  smoothings = [];
  sent = [];
  during = null;
  const yes = {
    available: true,
    reply: { answer: 'yes', confidence: 95, people: 1, youngestAge: 35, bare: 'no', anatomy: 'ok' },
  };
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }),
    ask: async () => yes,
    askClip: async () => yes,
    passes: () => true,
    log: () => undefined,
  } as never);
  const comfy = globalThis.fetch;
  const entryOf = (job: Smoothing) => ({
    status: { completed: true, status_str: 'success', messages: [] },
    outputs: { '6': { images: [{ filename: job.out, subfolder: '', type: 'output' }] } },
  });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== COMFY) return comfy(input, init);
    if (init?.method === 'POST' && /^\/(prompt|upload\/)/.test(url.pathname)) {
      sent.push(url.pathname);
    }
    const named = url.searchParams.get('filename') ?? '';
    if (url.pathname === '/view' && named.endsWith('.mp4')) {
      const bytes = comfyFiles.get(named);
      if (!bytes) return new Response('no', { status: 404 });
      const headers = { 'content-type': 'video/mp4', 'content-length': String(bytes.length) };
      return new Response(init?.method === 'HEAD' ? null : new Uint8Array(bytes), { headers });
    }
    if (url.pathname === '/prompt') {
      const body = JSON.parse(String(init?.body)) as {
        prompt_id: string;
        prompt: Record<string, { class_type: string; inputs: { file?: string } }>;
      };
      if (body.prompt['6']?.class_type === 'SaveVideo') {
        const from = body.prompt['1']!.inputs.file!;
        const out = `castcut-smooth_0000${smoothings.length + 1}_.mp4`;
        comfyFiles.set(out, comfyFiles.get(from)!);
        smoothings.push({ id: body.prompt_id, from, out });
        return Response.json({ prompt_id: body.prompt_id, number: 1 });
      }
    }
    if (url.pathname.startsWith('/history/')) {
      const id = decodeURIComponent(url.pathname.slice('/history/'.length));
      const job = smoothings.find(each => each.id === id);
      if (job) {
        const look = during;
        during = null;
        await look?.();
        during = look;
        return Response.json({ [job.id]: entryOf(job) });
      }
    }
    if (url.pathname === '/api/jobs') {
      const jobs = smoothings.map(job => ({ id: job.id, status: 'completed', create_time: 1 }));
      return Response.json({ jobs });
    }
    return comfy(input, init);
  }) as typeof fetch;
});

/** A clip of theirs on ComfyUI: its address. */
function clipOf(who: Account, name: string, colour: string): string {
  comfyFiles.set(name, clip(colour));
  m.owners.recordComfyJobOwner(`job-of-${name}`, who.id ?? '', { comfyUrl: COMFY });
  m.owners.recordComfyJobOutputs(`job-of-${name}`, [
    { filename: name, subfolder: '', type: 'output' },
  ]);
  return view(name);
}
/** They line up a render of one clip (again while the clip waits for its picture check). */
async function lineUp(who: Account, url: string, smoothMotion = true): Promise<string> {
  const body = {
    label: `${who.id ?? 'local'}’s film`,
    filename: 'x',
    request: { smoothMotion, shots: [{ url, kind: 'clip', durationSec: 1.5 }] },
  };
  for (let tries = 0; tries < 20; tries += 1) {
    const response = await as(who, () => m.renders.POST(ask(who, '/api/cut/renders', body)));
    if (response.status === 202) {
      return ((await response.json()) as { render: { id: string } }).render.id;
    }
    assert.equal(response.status, 409, await response.text());
    await m.untraced.untracedChecksIdle();
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('the render was not taken');
}
/** From here renders only wait, as in a server about to stop. */
function hold(): void {
  const queue = m.queue.createCutRenderQueue();
  queue.close();
  holder.__castcutCutRenders = queue as never;
}
/** The server starts again and works through the queue: no request is being answered. */
async function restart(): Promise<void> {
  delete holder.__castcutCutRenders;
  await m.queue.cutRenderQueue().list();
  await m.queue.cutRenderQueue().idle();
}
const opens = async (who: Account, name: string, type = 'output') =>
  (await as(who, () => m.view.GET(ask(who, view(name, type))))).status;
const film = async (who: Account, id: string) =>
  (await as(who, () => m.renders.GET(ask(who, `/api/cut/renders?id=${id}&download=film`)))).status;
const ownersOf = (filename: string, type = 'output') =>
  m.owners.comfyFileOwners({ filename, subfolder: '', type }).map(row => row.owner);
const renderOf = async (id: string) => (await m.queue.cutRenderQueue().get(id))!;
/** What the notices for this account say about the job `id`. */
const saidTo = (owner: string, admin: boolean, id: string) =>
  m.notices
    .readServerNotices({ owner, admin, sinceAt: 0 })
    .notices.filter(notice => notice.key.includes(id))
    .map(notice => notice.body);

describe('a queued render runs for the account that lined it up', () => {
  for (const firstRole of ['user', 'admin'] as const) {
    it(`two accounts, Smooth motion on, the first an ${firstRole}`, async () => {
      userOf('sign-in on');
      const first = account('first', firstRole);
      const second = account('second');
      const firstUrl = clipOf(first, 'first-clip.mp4', 'green');
      const secondUrl = clipOf(second, 'second-clip.mp4', 'red');
      const listed = new Set<string>();
      during = async () => {
        const response = await as(first, () => m.jobs.GET(ask(first, '/api/comfyui/jobs')));
        for (const job of ((await response.json()) as { jobs: { id: string }[] }).jobs) {
          listed.add(job.id);
        }
      };
      const a = await lineUp(first, firstUrl);
      const b = await lineUp(second, secondUrl);
      await m.queue.cutRenderQueue().idle();

      assert.equal((await renderOf(a)).status, 'done');
      assert.equal((await renderOf(b)).status, 'done');
      assert.equal(smoothings.length, 2);
      const [one, two] = smoothings as [Smoothing, Smoothing];
      const said = async (job: Smoothing) => ({
        file: ownersOf(job.out),
        job: m.owners.comfyJobOwners(job.id),
        staged: ownersOf(job.from, 'input'),
        firstOpens: [await opens(first, job.out), await opens(first, job.from, 'input')],
        secondOpens: [await opens(second, job.out), await opens(second, job.from, 'input')],
      });
      assert.deepEqual(await said(one), {
        file: ['first'],
        job: ['first'],
        staged: ['first'],
        firstOpens: [200, 200],
        secondOpens: [404, 404],
      });
      assert.deepEqual(await said(two), {
        file: ['second'],
        job: ['second'],
        staged: ['second'],
        firstOpens: [404, 404],
        secondOpens: [200, 200],
      });
      assert.deepEqual([...listed], [one.id]);
    });
  }

  it('guard: with Smooth motion off nothing goes to ComfyUI, and each has its film', async () => {
    userOf('sign-in on');
    const first = account('first');
    const second = account('second');
    const urls = [clipOf(first, 'a.mp4', 'green'), clipOf(second, 'b.mp4', 'red')] as const;
    const a = await lineUp(first, urls[0], false);
    const b = await lineUp(second, urls[1], false);
    await m.queue.cutRenderQueue().idle();
    assert.deepEqual(sent, []);
    assert.deepEqual(
      [await film(first, a), await film(second, b), await film(first, b)],
      [200, 200, 404]
    );
  });

  for (const mode of ['sign-in on', 'sign-in off'] as const) {
    it(`started by a restart, ${mode}: the file is tied to its job`, async () => {
      userOf(mode);
      const who = mode === 'sign-in on' ? account('carol') : LOCAL;
      const url = clipOf(who, 'src.mp4', 'red');
      hold();
      const id = await lineUp(who, url);
      await restart();
      assert.equal((await renderOf(id)).status, 'done');
      const [job] = smoothings as [Smoothing];
      const owner = who.id ?? '';
      assert.deepEqual(
        [ownersOf(job.out), m.owners.comfyJobOwners(job.id), ownersOf(job.from, 'input')],
        [[owner], [owner], [owner]]
      );
      assert.equal(await opens(who, job.out), 200);
    });
  }

  it('guard: sign-in off by now and its account gone: it runs and its files open', async () => {
    userOf('sign-in on');
    const carol = account('carol');
    const url = clipOf(carol, 'src.mp4', 'red');
    hold();
    const id = await lineUp(carol, url);
    // Sign-in is off only with no account left (auth/store.ts isAuthEnabled).
    m.db.getStudioDb().exec('DELETE FROM users');
    userOf('sign-in off');
    assert.equal(m.auth.isAuthEnabled(), false);
    await restart();
    assert.equal((await renderOf(id)).status, 'done');
    const [job] = smoothings as [Smoothing];
    assert.deepEqual(m.owners.comfyJobOwners(job.id), ['carol']);
    assert.deepEqual(
      [await opens(LOCAL, job.out), await opens(LOCAL, job.from, 'input'), await film(LOCAL, id)],
      [200, 200, 200]
    );
  });

  for (const [why, words] of [
    ['gone', /no longer exists/],
    ['disabled', /is disabled/],
    ['lined up with sign-in off', /no account is recorded/],
  ] as const) {
    it(`its account is ${why}: not rendered, said, and the next one runs`, async () => {
      const off = why === 'lined up with sign-in off';
      userOf(off ? 'sign-in off' : 'sign-in on');
      hold();
      const carol = off ? LOCAL : account('carol');
      const id = await lineUp(carol, clipOf(carol, 'src.mp4', 'red'));
      if (off) userOf('sign-in on');
      account('boss', 'admin');
      const second = account('second');
      const next = await lineUp(second, clipOf(second, 'next.mp4', 'green'));
      if (why === 'gone') m.auth.deleteUser('carol');
      if (why === 'disabled') account('carol', 'user', false);
      sent = [];
      await restart();

      const refused = await renderOf(id);
      assert.equal(refused.status, 'error');
      assert.match(refused.error ?? '', /^Not rendered: /);
      assert.match(refused.error ?? '', words);
      assert.match(refused.error ?? '', /The cut itself is unchanged\.$/);
      // Only the next one's clip and job.
      assert.deepEqual(sent, ['/upload/image', '/prompt']);
      assert.deepEqual(m.owners.comfyJobOwners(smoothings[0]!.id), ['second']);
      assert.equal((await renderOf(next)).status, 'done');
      assert.deepEqual(saidTo('boss', true, id), [refused.error]);
      assert.deepEqual(saidTo('second', false, id), []);
    });
  }
});

describe('an account that can’t be looked up', () => {
  it('counts as one that may not go on', () => {
    userOf('sign-in on');
    account('carol');
    assert.equal(m.runOwner.jobOwnerRefusal('carol', 'lined it up'), null);
    m.db.getStudioDb().exec('ALTER TABLE users RENAME TO users_away');
    m.auth.invalidateAuthStoreCache();
    try {
      assert.match(
        m.runOwner.jobOwnerRefusal('carol', 'lined it up') ?? '',
        /could not be looked up/
      );
    } finally {
      m.db.getStudioDb().exec('ALTER TABLE users_away RENAME TO users');
    }
  });

  it('with sign-in on, a job needs an account on record', () => {
    userOf('sign-in on');
    for (const owner of [null, undefined, '', '  ', '_global', '@admin']) {
      assert.equal(typeof m.runOwner.jobOwnerRefusal(owner, 'lined it up'), 'string');
    }
  });
});

describe('a line read runs for the account that asked for it', () => {
  let ranAs: Array<string | null> = [];
  let stopped = false;
  const wavOf = (line: string) => `${line}.wav`;
  beforeEach(() => {
    ranAs = [];
    stopped = false;
    m.lines.resetLineReadJobsForTest();
    // A line's read as the app makes one: a job on ComfyUI and the sound it wrote.
    m.lines.setLineReaderForTest(async ({ line }) => {
      if (stopped) return new Promise<never>(() => {});
      ranAs.push(await m.context.currentComfyOwner());
      sent.push(line);
      comfyFiles.set(wavOf(line), Buffer.from(`RIFF${line}`));
      await m.context.noteQueuedComfyJob(`job-${line}`, COMFY);
      m.context.noteComfyJobOutputs(`job-${line}`, [
        { filename: wavOf(line), subfolder: '', type: 'output' },
      ]);
      return { url: view(wavOf(line)) };
    });
  });
  const lineOf = (line: string) => ({ key: line, input: { line, speaker: 'woman' as const } });
  const askFor = async (who: Account, lines: string[]) => {
    const body = { label: 'x', lines: lines.map(lineOf) };
    const response = await as(who, () =>
      m.readLines.POST(ask(who, '/api/film/read-lines/job', body))
    );
    assert.equal(response.status, 200);
    return ((await response.json()) as { job: { id: string } }).job.id;
  };
  /** The server stopped while it read `lines` of theirs. */
  const cutOff = async (who: Account, lines: string[]) => {
    stopped = true;
    const id = await askFor(who, lines);
    await new Promise(resolve => setTimeout(resolve, 20));
    m.lines.resetLineReadJobsForTest();
    m.serverJobs.restartServerJobsForTest();
    stopped = false;
    return id;
  };

  it('guard: asked for and read in one go', async () => {
    userOf('sign-in on');
    const first = account('first');
    const second = account('second');
    await m.lines.lineReadJobSettled(await askFor(second, ['hello']));
    assert.deepEqual(ranAs, ['second']);
    assert.deepEqual(
      [await opens(first, wavOf('hello')), await opens(second, wavOf('hello'))],
      [404, 200]
    );
  });

  it('carried on after a restart', async () => {
    userOf('sign-in on');
    const first = account('first');
    const second = account('second');
    const id = await cutOff(second, ['hello']);
    const mine = await askFor(first, ['mine']);
    await m.lines.lineReadJobSettled(id);
    await m.lines.lineReadJobSettled(mine);
    assert.deepEqual(ranAs, ['second', 'first']);
    assert.deepEqual(
      [await opens(first, wavOf('hello')), await opens(second, wavOf('hello'))],
      [404, 200]
    );
    assert.deepEqual(
      [await opens(first, wavOf('mine')), await opens(second, wavOf('mine'))],
      [200, 404]
    );
  });

  for (const mode of ['sign-in on', 'sign-in off'] as const) {
    it(`carried on by the server's own start, ${mode}`, async () => {
      userOf(mode);
      const who = mode === 'sign-in on' ? account('second') : LOCAL;
      const id = await cutOff(who, ['hello']);
      m.lines.resumeLineReadJobs();
      await m.lines.lineReadJobSettled(id);
      assert.deepEqual(ranAs, [who.id ?? '']);
      assert.deepEqual(ownersOf(wavOf('hello')), [who.id ?? '']);
      assert.equal(await opens(who, wavOf('hello')), 200);
    });
  }

  for (const [why, words] of [
    ['gone', /no longer exists/],
    ['disabled', /is disabled/],
    ['asked for with sign-in off', /no account is recorded/],
  ] as const) {
    it(`its account is ${why}: nothing is read, it is said, and the next job runs`, async () => {
      const off = why === 'asked for with sign-in off';
      userOf(off ? 'sign-in off' : 'sign-in on');
      const carol = off ? LOCAL : account('carol');
      const id = await cutOff(carol, ['hello', 'again']);
      if (off) userOf('sign-in on');
      account('boss', 'admin');
      const second = account('second');
      if (why === 'gone') m.auth.deleteUser('carol');
      if (why === 'disabled') account('carol', 'user', false);
      sent = [];
      m.lines.resumeLineReadJobs();
      const job = (await m.lines.lineReadJobSettled(id))!;
      await m.lines.lineReadJobSettled(await askFor(second, ['mine']));

      assert.deepEqual(sent, ['mine']);
      assert.deepEqual([job.status, job.done, job.failed], ['error', 2, 2]);
      assert.match(job.error ?? '', /^Not read: /);
      assert.match(job.error ?? '', words);
      assert.match(job.error ?? '', /The cut itself is unchanged\.$/);
      assert.deepEqual(saidTo('boss', true, id), [job.error]);
      assert.deepEqual(saidTo('second', false, id), []);
    });
  }
});

describe('a job nobody can be told for', () => {
  it('is named in the server log', async t => {
    userOf('sign-in on');
    const warned = t.mock.method(console, 'warn', () => undefined);
    await m.context.noteQueuedComfyJob('a-job-of-no-one', COMFY);
    const said = warned.mock.calls.map(call => call.arguments.join(' '));
    assert.equal(said.filter(line => line.includes('a-job-of-no-one')).length, 1);
    assert.deepEqual(m.owners.comfyJobOwners('a-job-of-no-one'), []);
  });
});
