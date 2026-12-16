/**
 * The question before "Interrupt queue": its words from the queue as read, and GET
 * /api/comfyui/interrupt (what ComfyUI runs and holds, each job marked Castcut's or not) against a
 * stand-in ComfyUI on a free local port.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import {
  interruptConfirmText,
  parseInterruptQueueRead,
  type InterruptQueueRead,
  type KnownQueueJob,
} from './interrupt-confirm';
import { goingRunJob } from '../server/run-interrupt';
import { forgetRunUtilityJob, noteRunUtilityJob } from '../server/run-utility-jobs';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const known =
  (jobs: Record<string, KnownQueueJob>) =>
  (promptId: string): KnownQueueJob | undefined =>
    jobs[promptId];

describe('interruptConfirmText (the owner’s wording, 2026-12-15)', () => {
  const kitchen = known({ 'p-ours': { label: 'Shot · Kitchen', percent: 40.2 } });

  it('no run: what is stopped, that its progress is lost, and what carries on', () => {
    const read: InterruptQueueRead = {
      running: { promptId: 'p-ours', castcut: true },
      waiting: [
        { promptId: 'p-ours-1', castcut: true },
        { promptId: 'p-other-1', castcut: false },
        { promptId: 'p-ours-2', castcut: true },
        { promptId: 'p-other-2', castcut: false },
        { promptId: 'p-ours-3', castcut: true },
      ],
    };
    const text = interruptConfirmText(read, kitchen);
    assert.equal(text.title, 'Stop “Shot · Kitchen” (40% done)?');
    assert.equal(
      text.body,
      "Its progress is lost. Castcut's 3 waiting jobs carry on. 2 jobs Castcut didn't start stay in ComfyUI's queue."
    );
    assert.equal(text.confirmLabel, 'Stop this render');
    assert.equal(text.cancelLabel, 'Keep running');
  });

  it('counts are singular for one, and a count of 0 is left out', () => {
    const one = interruptConfirmText(
      {
        running: { promptId: 'p-ours', castcut: true },
        waiting: [
          { promptId: 'p-ours-1', castcut: true },
          { promptId: 'p-other-1', castcut: false },
        ],
      },
      kitchen
    );
    assert.equal(
      one.body,
      "Its progress is lost. Castcut's 1 waiting job carries on. 1 job Castcut didn't start stays in ComfyUI's queue."
    );
    const none = interruptConfirmText(
      { running: { promptId: 'p-ours', castcut: true }, waiting: [] },
      known({ 'p-ours': { label: 'Shot · Kitchen', percent: null } })
    );
    assert.equal(none.title, 'Stop “Shot · Kitchen”?');
    assert.equal(none.body, 'Its progress is lost.');
  });

  it('during a run: says what the run does next, as run-loop-server.ts does it', () => {
    const during = (run: InterruptQueueRead['waiting'][number]['run']) =>
      interruptConfirmText(
        {
          running: { promptId: 'p-ours', castcut: true, run },
          waiting: [
            { promptId: 'p-ours-1', castcut: true },
            { promptId: 'p-ours-2', castcut: true },
            { promptId: 'p-ours-3', castcut: true },
            { promptId: 'p-other-1', castcut: false },
            { promptId: 'p-other-2', castcut: false },
          ],
        },
        kitchen
      );
    const pauses = during('pauses');
    assert.equal(pauses.title, 'Stop “Shot · Kitchen” (40% done)?');
    assert.equal(
      pauses.body,
      "Its progress is lost. The run pauses. Castcut's 3 waiting jobs carry on. 2 jobs Castcut didn't start stay in ComfyUI's queue."
    );
    assert.match(during('next-shot').body ?? '', /^Its progress is lost\. The run moves on to the next shot\. /);
    assert.match(
      during('other-take').body ?? '',
      /^Its progress is lost\. The run goes on with this shot's other take, or pauses if that one fails too\. /
    );
    // Never "starts again": the run doesn't queue the same shot again by itself.
    for (const run of ['pauses', 'next-shot', 'other-take'] as const) {
      assert.doesNotMatch(during(run).body ?? '', /again|restart/i);
    }
  });

  it('a run’s take with no Gallery entry here: named by the shot the server’s run gives', () => {
    const text = interruptConfirmText({
      running: { promptId: 'p-run', castcut: true, run: 'pauses', label: 'Shot · Kitchen' },
      waiting: [{ promptId: 'p-run-ahead', castcut: true }],
    });
    assert.equal(text.title, 'Stop “Shot · Kitchen”?');
    assert.equal(text.body, "Its progress is lost. The run pauses. Castcut's 1 waiting job carries on.");
    // The Gallery's own entry wins, with its live progress.
    assert.equal(
      interruptConfirmText(
        { running: { promptId: 'p-run', castcut: true, label: 'Shot · Kitchen' }, waiting: [] },
        known({ 'p-run': { label: 'Shot · Kitchen · Robin', percent: 40 } })
      ).title,
      'Stop “Shot · Kitchen · Robin” (40% done)?'
    );
  });

  it('a job Castcut didn’t start: said in the question; Keep running stays the answer offered first', () => {
    const text = interruptConfirmText({
      running: { promptId: 'p-other', castcut: false },
      waiting: [
        { promptId: 'p-other-2', castcut: false },
        { promptId: 'p-ours-1', castcut: true },
      ],
    });
    assert.equal(text.title, 'Stop the running job?');
    assert.equal(
      text.body,
      "This job wasn't started by Castcut. Its progress is lost. Castcut's 1 waiting job carries on. 1 job Castcut didn't start stays in ComfyUI's queue."
    );
    assert.equal(text.cancelLabel, 'Keep running');
    assert.equal(text.confirmLabel, 'Stop this render');
  });

  it('a job of Castcut’s with no label here: "the running job"', () => {
    const text = interruptConfirmText({
      running: { promptId: 'p-server-run', castcut: true },
      waiting: [{ promptId: 'p-x', castcut: true }],
    });
    assert.equal(text.title, 'Stop the running job?');
    assert.equal(text.body, "Its progress is lost. Castcut's 1 waiting job carries on.");
  });

  it('a job in this Gallery is Castcut’s even without the server’s record', () => {
    const text = interruptConfirmText(
      {
        running: { promptId: 'p-gallery', castcut: false },
        waiting: [{ promptId: 'p-gallery-2', castcut: false }],
      },
      known({ 'p-gallery': { label: 'Shot 1 take 1', percent: 0 }, 'p-gallery-2': {} })
    );
    assert.equal(text.title, 'Stop “Shot 1 take 1” (0% done)?');
    assert.equal(text.body, "Its progress is lost. Castcut's 1 waiting job carries on.");
  });

  it('nothing rendering: says so plainly, with only Close (nothing to stop)', () => {
    const text = interruptConfirmText({
      running: null,
      waiting: [
        { promptId: 'p-ours-1', castcut: true },
        { promptId: 'p-other-1', castcut: false },
      ],
    });
    assert.equal(text.title, 'Nothing is rendering right now.');
    assert.equal(text.body, undefined);
    assert.equal(text.confirmLabel, undefined);
    assert.equal(text.cancelLabel, 'Close');
  });

  it('couldn’t check: still asks, and says it couldn’t check', () => {
    const text = interruptConfirmText(null, kitchen);
    assert.equal(text.title, 'Stop the running job?');
    assert.equal(text.body, "Couldn't check what's running on ComfyUI.");
    assert.equal(text.confirmLabel, 'Stop this render');
    assert.equal(text.cancelLabel, 'Keep running');
  });
});

describe('goingRunJob (a going run’s job: its shot, and what the run does if it is stopped)', () => {
  const going = (extra: Record<string, unknown> = {}, state = 'running') => ({
    sceneTool: {
      run: {
        state,
        current: { sceneId: 's1', promptId: 'take-1' },
        ahead: { sceneId: 's2', promptId: 'take-2' },
      },
      activeSceneId: 's3',
      scenes: [
        { id: 's0', name: 'Hall', takes: [{ promptId: 'old', clipPromptId: 'clip-old' }] },
        { id: 's1', name: 'Kitchen', takes: [] },
        { id: 's2', name: 'Window', takes: [] },
        { id: 's3', name: 'Porch', takes: [] },
      ],
      stills: [{ promptId: 'kept', clipPromptId: 'clip-1' }],
    },
    ...extra,
  });

  it('its take (or the next one queued ahead): the run pauses; named by its shot', () => {
    assert.deepEqual(goingRunJob([going()], 'take-1'), { next: 'pauses', label: 'Shot · Kitchen' });
    assert.deepEqual(goingRunJob([going()], 'take-2'), { next: 'pauses', label: 'Shot · Window' });
  });

  it('one of a shot’s two takes: the other take, on the first’s shot', () => {
    const pair = going({ secondTakes: { 'take-1': 'take-1b' } });
    assert.deepEqual(goingRunJob([pair], 'take-1'), { next: 'other-take', label: 'Shot · Kitchen' });
    assert.deepEqual(goingRunJob([pair], 'take-1b'), { next: 'other-take', label: 'Shot · Kitchen' });
  });

  it('its clip: the run moves on; named as the shot’s clip', () => {
    assert.deepEqual(goingRunJob([going()], 'clip-1'), {
      next: 'next-shot',
      label: 'Shot · Porch · clip',
    });
    assert.deepEqual(goingRunJob([going()], 'clip-old'), {
      next: 'next-shot',
      label: 'Shot · Hall · clip',
    });
  });

  it('a shot with no name: no label; no going run’s job, or a run not going: nothing', () => {
    const nameless = going();
    nameless.sceneTool.scenes = [];
    assert.deepEqual(goingRunJob([nameless], 'take-1'), { next: 'pauses' });
    assert.equal(goingRunJob([going()], 'someone-else'), null);
    assert.equal(goingRunJob([going({}, 'paused')], 'take-1'), null);
    assert.equal(goingRunJob([null, 'x', {}], 'take-1'), null);
    assert.equal(goingRunJob([going()], ''), null);
  });
});

describe('parseInterruptQueueRead', () => {
  it('takes the route’s answer and refuses anything else', () => {
    assert.deepEqual(
      parseInterruptQueueRead({
        ok: true,
        running: { promptId: 'a', castcut: true },
        waiting: [{ promptId: 'b', castcut: false }],
      }),
      { running: { promptId: 'a', castcut: true }, waiting: [{ promptId: 'b', castcut: false }] }
    );
    assert.deepEqual(parseInterruptQueueRead({ ok: true, running: null, waiting: [] }), {
      running: null,
      waiting: [],
    });
    // What a going run does next rides on the job; an unknown value is dropped, not trusted.
    assert.deepEqual(
      parseInterruptQueueRead({
        ok: true,
        running: { promptId: 'a', castcut: true, run: 'pauses', label: ' Shot · Kitchen ' },
        waiting: [{ promptId: 'b', castcut: true, run: 'restarts', label: 7 }],
      }),
      {
        running: { promptId: 'a', castcut: true, run: 'pauses', label: 'Shot · Kitchen' },
        waiting: [{ promptId: 'b', castcut: true }],
      }
    );
    assert.equal(parseInterruptQueueRead({ ok: false, error: 'x' }), null);
    assert.equal(parseInterruptQueueRead({ ok: true, running: { promptId: 1 }, waiting: [] }), null);
    assert.equal(parseInterruptQueueRead({ ok: true, running: null, waiting: [{}] }), null);
    assert.equal(parseInterruptQueueRead(null), null);
  });
});

describe('GET /api/comfyui/interrupt (what an interrupt would stop)', () => {
  let server: http.Server;
  let comfyUrl = '';
  let queue: { running: string[]; pending: string[]; status: number } = {
    running: [],
    pending: [],
    status: 200,
  };
  let posts = 0;
  let tempDir = '';
  const saved: Record<string, string | undefined> = {};
  const KEYS = ['PROMPT_DATA_DIR', 'COMFYUI_API_URL', 'PROMPT_AUTH_ENABLED', 'PROMPT_API_TOKEN'];
  let GET: (request: Request) => Promise<Response>;
  let owners: typeof import('../sqlite/comfy-file-owners');
  let db: typeof import('../sqlite/studio-db');

  before(async () => {
    ({ GET } = await import('../../app/api/comfyui/interrupt/route'));
    owners = await import('../sqlite/comfy-file-owners');
    db = await import('../sqlite/studio-db');
    server = http.createServer((req, res) => {
      if (req.method !== 'GET') posts += 1;
      if (req.url === '/queue' && req.method === 'GET') {
        res.writeHead(queue.status, { 'content-type': 'application/json' });
        return res.end(
          JSON.stringify({
            queue_running: queue.running.map((id, i) => [i, id, {}, {}, []]),
            queue_pending: queue.pending.map((id, i) => [i + 1, id, {}, {}, []]),
          })
        );
      }
      res.writeHead(404);
      res.end('{}');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    comfyUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  beforeEach(() => {
    for (const key of KEYS) saved[key] = process.env[key];
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-interrupt-read-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.COMFYUI_API_URL = comfyUrl;
    delete process.env.PROMPT_AUTH_ENABLED;
    delete process.env.PROMPT_API_TOKEN;
    queue = { running: [], pending: [], status: 200 };
    posts = 0;
  });
  afterEach(() => {
    db.closeStudioDb();
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const read = () => GET(new Request('http://127.0.0.1/api/comfyui/interrupt'));

  it('marks each job Castcut queued (the server’s record) and sends ComfyUI nothing', async () => {
    owners.recordComfyJobOwner('p-ours', '', { comfyUrl });
    owners.recordComfyJobOwner('p-ours-2', '', { comfyUrl });
    queue.running = ['p-ours'];
    queue.pending = ['p-other-1', 'p-ours-2', 'p-other-2'];
    const response = await read();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(parseInterruptQueueRead(body), {
      running: { promptId: 'p-ours', castcut: true },
      waiting: [
        { promptId: 'p-other-1', castcut: false },
        { promptId: 'p-ours-2', castcut: true },
        { promptId: 'p-other-2', castcut: false },
      ],
    });
    assert.equal(posts, 0);
    assert.equal(
      interruptConfirmText(parseInterruptQueueRead(body)).body,
      "Its progress is lost. Castcut's 1 waiting job carries on. 2 jobs Castcut didn't start stay in ComfyUI's queue."
    );
  });

  it('a going run’s take: its shot named and what the run does next; its waiting jobs are Castcut’s', async () => {
    const runs = await import('../sqlite/scene-run-patches');
    runs.writeRunState('', 'run-1', {
      sceneTool: {
        run: {
          state: 'running',
          current: { sceneId: 's1', promptId: 'p-run' },
          ahead: { sceneId: 's2', promptId: 'p-run-ahead' },
        },
        scenes: [
          { id: 's1', name: 'Kitchen', takes: [] },
          { id: 's2', name: 'Window', takes: [] },
        ],
      },
    });
    runs.writeRunState('', 'run-0', {
      sceneTool: { run: { state: 'done', current: { sceneId: 's1', promptId: 'p-old' } } },
    });
    // Neither run job is in the owner record: the run's saved copy says they're Castcut's.
    queue.running = ['p-run'];
    queue.pending = ['p-run-ahead', 'p-other-1'];
    const body = await (await read()).json();
    assert.deepEqual(parseInterruptQueueRead(body), {
      running: { promptId: 'p-run', castcut: true, run: 'pauses', label: 'Shot · Kitchen' },
      waiting: [
        { promptId: 'p-run-ahead', castcut: true },
        { promptId: 'p-other-1', castcut: false },
      ],
    });
    // No Gallery entry on the page: the shot's name from the run, no progress.
    const text = interruptConfirmText(parseInterruptQueueRead(body));
    assert.equal(text.title, 'Stop “Shot · Kitchen”?');
    assert.equal(
      text.body,
      "Its progress is lost. The run pauses. Castcut's 1 waiting job carries on. 1 job Castcut didn't start stays in ComfyUI's queue."
    );
    // A run that isn't going says nothing about its job.
    queue.running = ['p-old'];
    queue.pending = [];
    assert.deepEqual(parseInterruptQueueRead(await (await read()).json()), {
      running: { promptId: 'p-old', castcut: false },
      waiting: [],
    });
  });

  it('a run’s cut from the wide (named in memory while the run waits): its shot, and the run pauses', async () => {
    noteRunUtilityJob('p-cut', { next: 'pauses', label: 'Shot · Window' });
    try {
      queue.running = ['p-cut'];
      queue.pending = [];
      const body = await (await read()).json();
      assert.deepEqual(parseInterruptQueueRead(body), {
        running: { promptId: 'p-cut', castcut: true, run: 'pauses', label: 'Shot · Window' },
        waiting: [],
      });
      const text = interruptConfirmText(parseInterruptQueueRead(body));
      assert.equal(text.title, 'Stop “Shot · Window”?');
      assert.equal(text.body, 'Its progress is lost. The run pauses.');
    } finally {
      forgetRunUtilityJob('p-cut');
    }
    // Forgotten once the run stops waiting on it: no longer a run's.
    assert.deepEqual(parseInterruptQueueRead(await (await read()).json())?.running, {
      promptId: 'p-cut',
      castcut: false,
    });
  });

  it('nothing on ComfyUI: nothing running, nothing waiting', async () => {
    assert.deepEqual(parseInterruptQueueRead(await (await read()).json()), {
      running: null,
      waiting: [],
    });
  });

  it('ComfyUI’s queue unreadable: 502, so the page says it couldn’t check', async () => {
    queue.status = 500;
    const response = await read();
    assert.equal(response.status, 502);
    assert.equal(parseInterruptQueueRead(await response.json()), null);
  });

  it('with sign-in on, only those who may stop the whole queue may read it (403)', async () => {
    process.env.PROMPT_AUTH_ENABLED = '1';
    assert.equal((await read()).status, 403);
  });
});
