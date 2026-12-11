import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import type { ClipExtendJob } from './extend';

// extend-server.ts reaches a module marked server-only, which throws outside a server bundle.
mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('Make it 30 s jobs (extend-server.ts, #240)', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'castcut-extend-jobs-'));
  const saved = process.env.PROMPT_DATA_DIR;
  before(() => {
    process.env.PROMPT_DATA_DIR = root;
  });
  after(() => {
    if (saved === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = saved;
    (globalThis as { __castcutClipExtendJobs?: Map<string, ClipExtendJob> }).__castcutClipExtendJobs?.clear();
    rmSync(root, { recursive: true, force: true });
  });

  it('a second copy of the module answers with the live job, not its start record', async () => {
    // Dev builds can load a route's modules more than once: a poll served by another copy read
    // the start record (running, 0/0) for as long as the job ran.
    const first = await import('./extend-server');
    const second = await import(`./extend-server.ts?copy=${Date.now()}`);
    assert.notEqual(first, second, 'two copies of the module');
    const live: ClipExtendJob = { id: 'extend-live-1', status: 'running', done: 0, total: 0 };
    const held = (globalThis as { __castcutClipExtendJobs?: Map<string, ClipExtendJob> })
      .__castcutClipExtendJobs;
    assert.ok(held, 'the jobs live on globalThis');
    held.set(live.id, live);
    // Progress as the job reports it (Object.assign on the held job).
    Object.assign(live, { total: 5, done: 2 });
    for (const copy of [first, second]) {
      assert.deepEqual(copy.getClipExtendJob(live.id), { ...live, total: 5, done: 2 });
      assert.equal(copy.clipExtendJobOwner(live.id), null);
    }
  });

  it('logs what each part was heard saying, with its part and render', async () => {
    const { partHearingLogLine } = await import('./extend-server');
    assert.equal(
      partHearingLogLine({
        part: 2,
        parts: 5,
        render: 3,
        renders: 3,
        line: 'Is that a challenge?',
        heard: 'Is that a challenge? This is what I sound like.',
        wrong: true,
      }),
      '[extend] part 2/5, render 3/3: heard wrong, made again — line "Is that a challenge?", heard "Is that a challenge? This is what I sound like."'
    );
    const long = 'word '.repeat(60).trim();
    const line = partHearingLogLine({ part: 1, parts: 1, render: 1, renders: 3, line: 'Hi.', heard: long, wrong: false });
    assert.match(line, /^\[extend\] part 1\/1, render 1\/3: heard right — line "Hi\.", heard "word/);
    assert.ok(line.length < 260, 'a long hearing is cut short');
  });
});

describe('the journal keeps the extend job’s stored shape (#240)', () => {
  it('leaves out the live answer’s linesHeardWrong', async () => {
    const { storedExtendJob } = await import('./extend-server');
    const job = {
      id: 'j1',
      status: 'completed' as const,
      done: 2,
      total: 2,
      url: '/x.mp4',
      linesHeardWrong: ['part 2: “hello”'],
    };
    assert.deepEqual(storedExtendJob(job), { id: 'j1', status: 'completed', done: 2, total: 2, url: '/x.mp4' });
  });
});
