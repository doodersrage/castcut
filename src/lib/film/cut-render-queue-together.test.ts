/**
 * Cut's render queue when two things happen at once (#969): nothing lined up is lost, a render that
 * finishes meanwhile is shown as finished, and a failed save doesn't stop the later ones. The real
 * queue on a real folder, with a stand-in encoder that finishes when told to. A file call is held
 * (never timed) to put the other change in the gap.
 */
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FilmAssembleJob } from '../video/assemble-jobs';
import {
  createCutRenderQueue,
  type CutRenderQueue,
  type CutRenderQueueDeps,
} from './cut-render-queue-server';
import { CUT_RENDER_KEEP_MS } from './cut-render-queue';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function until(what: string, test: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (await test()) return;
    await wait(5);
  }
  throw new Error(`Never happened: ${what}`);
}

describe('cut render queue, two changes at once (#969)', () => {
  let dataDir = '';
  let jobs: Map<string, FilmAssembleJob>;
  let queues: CutRenderQueue[] = [];
  let releases: Array<() => void> = [];
  let notices: Array<{ key: string; title: string; body?: string; tone: string }> = [];
  let busy = false;
  let now = 0;

  const dir = () => path.join(dataDir, 'cut-renders');
  const index = () => path.join(dir(), 'queue.json');

  function open(): CutRenderQueue {
    const deps: CutRenderQueueDeps = {
      dir,
      dataDir: () => dataDir,
      start: async () => {
        const id = `job${jobs.size + 1}`;
        jobs.set(id, {
          id,
          status: 'running',
          ratio: 0.5,
          label: 'Encoding…',
          createdAt: 1,
          updatedAt: 1,
        });
        return { id };
      },
      job: id => jobs.get(id) ?? null,
      stems: () => null,
      refs: () => null,
      busy: () => busy,
      forget: () => undefined,
      pollMs: 5,
      now: () => now,
      refusal: () => null,
      notify: notice => void notices.push(notice),
    };
    const queue = createCutRenderQueue(deps);
    queues.push(queue);
    return queue;
  }

  const add = (queue: CutRenderQueue, label: string) =>
    queue.add({
      label,
      filename: label,
      request: { shots: [{ url: '/a.png', title: 'A', kind: 'still' }] },
      userId: null,
    });

  const states = async (queue: CutRenderQueue) =>
    (await queue.peek()).map(entry => `${entry.label}: ${entry.status}`).sort();
  const statusOf = async (queue: CutRenderQueue, id: string) => (await queue.get(id))?.status;
  const stored = () =>
    (JSON.parse(fs.readFileSync(index(), 'utf8')) as Array<{ label: string }>)
      .map(entry => entry.label)
      .sort();

  /** The encoder's running job is done: its film is where the encode writes it. */
  function finishEncode(): void {
    const job = [...jobs.values()].at(-1)!;
    fs.writeFileSync(path.join(dataDir, `${job.id}.mp4`), 'film bytes');
    Object.assign(job, {
      status: 'completed',
      extension: 'mp4',
      outputRelativePath: `${job.id}.mp4`,
    });
  }

  /** The next call of a file function on a matching file does its work, and answers when released. */
  function hold(method: 'readFile' | 'writeFile' | 'rm', matches: (file: string) => boolean) {
    let release = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    releases.push(release);
    const state = { reached: false, release };
    const real = fsp[method] as (...args: unknown[]) => Promise<unknown>;
    mock.method(fsp, method, async (...args: unknown[]) => {
      if (!state.reached && matches(String(args[0]))) {
        state.reached = true;
        const result = await real(...args);
        await gate;
        return result;
      }
      return real(...args);
    });
    return state;
  }
  const isSnapshot = (file: string) => /^r[a-z0-9]+\.json$/.test(path.basename(file));

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-cut-together-'));
    jobs = new Map();
    queues = [];
    releases = [];
    notices = [];
    busy = false;
    now = Date.UTC(2026, 11, 1);
  });
  afterEach(async () => {
    for (const queue of queues) queue.close();
    for (const release of releases) release();
    for (const job of jobs.values()) {
      if (job.status === 'running') Object.assign(job, { status: 'error', error: 'test over' });
    }
    await Promise.all(queues.map(queue => queue.idle()));
    mock.restoreAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('two renders added at the same moment are both in the queue, and on disk', async () => {
    busy = true;
    const queue = open();
    await queue.peek();
    await Promise.all([add(queue, 'one'), add(queue, 'two')]);
    assert.deepEqual(await states(queue), ['one: waiting', 'two: waiting']);
    assert.deepEqual(stored(), ['one', 'two']);
  });

  /** Render one finishes while two's snapshot is being written; two is lined up after it. */
  async function finishDuringAdd(queue: CutRenderQueue, beforeTwoIsIn = () => {}) {
    const one = await add(queue, 'one');
    await until('one encodes', () => jobs.size === 1);
    const held = hold('writeFile', isSnapshot);
    const adding = add(queue, 'two');
    await until('two is being written', () => held.reached);
    finishEncode();
    await until('one is done', async () => (await statusOf(queue, one.id)) === 'done');
    await queue.idle();
    beforeTwoIsIn();
    held.release();
    return { one, two: await adding };
  }

  it('a render that finishes during an add is done: the next starts, and it can be removed', async () => {
    const queue = open();
    const { one, two } = await finishDuringAdd(queue);
    assert.equal(await statusOf(queue, one.id), 'done');
    await until('two encodes', () => jobs.size === 2);
    assert.equal(await queue.remove(one.id), 'removed');
    finishEncode();
    await queue.idle();
    assert.equal(await statusOf(queue, two.id), 'done');
    assert.deepEqual(await states(queue), ['two: done']);
  });

  it('the same with a restart in between: still done, with its film, and the next starts', async () => {
    const first = open();
    const { one, two } = await finishDuringAdd(first, () => first.close());
    await first.idle();
    const second = open();
    await second.list();
    await until('nothing runs or two encodes', async () => {
      const all = await second.peek();
      return jobs.size === 2 || !all.some(entry => entry.status === 'waiting');
    });
    assert.equal(await statusOf(second, one.id), 'done');
    assert.equal(fs.existsSync((await second.filePath(one.id, 'film')) ?? ''), true);
    await until('two encodes', () => jobs.size === 2);
    finishEncode();
    await second.idle();
    assert.equal(await statusOf(second, two.id), 'done');
  });

  it('two first looks after a restart: the slower one keeps what was added meanwhile', async () => {
    busy = true;
    const before = open();
    await add(before, 'old');
    before.close();
    await before.idle();

    const queue = open();
    const held = hold('readFile', file => file === index());
    const slow = queue.peek();
    await until('the first look reads the file', () => held.reached);
    // With one shared read the add waits for it; with two, it is through before the slow one.
    const adding = add(queue, 'new');
    await Promise.race([adding, wait(100)]);
    held.release();
    await Promise.all([slow, adding]);
    assert.deepEqual(await states(queue), ['new: waiting', 'old: waiting']);
    await add(queue, 'last');
    assert.deepEqual(stored(), ['last', 'new', 'old']);
  });

  it('a render added while old ones are cleared stays in the queue', async () => {
    const queue = open();
    const old = await add(queue, 'old');
    await until('old encodes', () => jobs.size === 1);
    finishEncode();
    await queue.idle();
    now += CUT_RENDER_KEEP_MS + 1;
    busy = true;
    const held = hold('rm', file => path.basename(file) === `${old.id}.mp4`);
    const sweeping = queue.list();
    await until('the old film is being deleted', () => held.reached);
    await add(queue, 'new');
    held.release();
    await sweeping;
    assert.deepEqual(await states(queue), ['new: waiting']);
    assert.deepEqual(stored(), ['new']);
    assert.equal(fs.existsSync(path.join(dir(), `${old.id}.mp4`)), false);
  });

  it('a failed save is said, once until one works, and the next save is written', async () => {
    busy = true;
    const queue = open();
    await queue.peek();
    // The list can't be written: its temporary file's name is taken by a folder.
    const blocked = `${index()}.tmp`;
    fs.mkdirSync(blocked, { recursive: true });
    await add(queue, 'one');
    await add(queue, 'two');
    assert.equal(fs.existsSync(index()), false);
    fs.rmdirSync(blocked);
    await add(queue, 'three');
    assert.equal(fs.existsSync(index()), true);
    assert.deepEqual(stored(), ['one', 'three', 'two']);

    // The notices are kept one per key.
    const said = () => new Set(notices.map(notice => notice.key)).size;
    assert.equal(said(), 1);
    assert.equal(notices[0]!.tone, 'danger');
    assert.equal(notices[0]!.title, 'Cut’s render queue couldn’t be saved');
    assert.equal(notices[0]!.body?.includes(dataDir), false);

    // Failing again later is said again.
    now += 1000;
    fs.mkdirSync(blocked);
    await add(queue, 'four');
    fs.rmdirSync(blocked);
    assert.equal(said(), 2);
  });

  it('a snapshot that can’t be written: the list stays as it was, and no half of it is left', async () => {
    busy = true;
    const queue = open();
    const one = await add(queue, 'one');
    const real = fsp.writeFile as (...args: unknown[]) => Promise<void>;
    let failed = false;
    mock.method(fsp, 'writeFile', async (...args: unknown[]) => {
      if (!isSnapshot(String(args[0]))) return real(...args);
      await real(args[0], String(args[1]).slice(0, 10));
      failed = true;
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    });
    await assert.rejects(add(queue, 'two'), /no space left/);
    assert.equal(failed, true);
    assert.deepEqual(await states(queue), ['one: waiting']);
    assert.deepEqual(stored(), ['one']);
    assert.deepEqual(fs.readdirSync(dir()).sort(), ['queue.json', `${one.id}.json`].sort());
  });
});
