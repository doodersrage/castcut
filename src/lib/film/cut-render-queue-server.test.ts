import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FilmAssembleJob, StartFilmAssembleInput } from '../video/assemble-jobs';
import { createCutRenderQueue, type CutRenderQueueDeps } from './cut-render-queue-server';
import { CUT_RENDER_READY, cutRenderLeftOutNote, cutRenderSoundNote } from './cut-render-queue';

const shots = [{ url: '/a.png', title: 'A', kind: 'still' as const }];

describe('cut render queue on the server', () => {
  let dataDir = '';
  let jobs: Map<string, FilmAssembleJob>;
  let started: StartFilmAssembleInput[];
  let busy = false;
  let fail = '';
  let soundLineNote: string | undefined;
  let leftOutNote: string | undefined;
  let refs: ReturnType<CutRenderQueueDeps['refs']>;
  let notices: Array<{ key: string; title: string; body?: string; tone: string; owner?: string | null }> = [];
  let clock = () => Date.now();
  const deps = (): CutRenderQueueDeps => ({
    dir: () => path.join(dataDir, 'cut-renders'),
    dataDir: () => dataDir,
    start: async input => {
      started.push(input);
      const id = `job${started.length}`;
      const job: FilmAssembleJob = {
        id,
        status: 'running',
        ratio: 0.5,
        label: 'Encoding…',
        createdAt: 1,
        updatedAt: 1,
      };
      jobs.set(id, job);
      // It finishes on the next poll: a film written where the encode writes it.
      setTimeout(() => {
        if (fail) {
          Object.assign(job, { status: 'error', error: fail });
          return;
        }
        fs.mkdirSync(path.join(dataDir, 'film-output'), { recursive: true });
        fs.writeFileSync(path.join(dataDir, 'film-output', `${id}.mp4`), 'film bytes');
        Object.assign(job, {
          status: 'completed',
          extension: 'mp4',
          outputRelativePath: path.join('film-output', `${id}.mp4`),
          ...(soundLineNote ? { soundLineNote } : {}),
          ...(leftOutNote ? { leftOutNote } : {}),
        });
      }, 1);
      return { id };
    },
    job: id => jobs.get(id) ?? null,
    stems: () => null,
    refs: () => refs,
    busy: () => busy,
    forget: id => void jobs.delete(id),
    pollMs: 5,
    now: () => clock(),
    refusal: () => null,
    notify: notice => void notices.push(notice),
  });

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-cut-renders-'));
    jobs = new Map();
    started = [];
    busy = false;
    fail = '';
    soundLineNote = undefined;
    leftOutNote = undefined;
    refs = null;
    notices = [];
    clock = () => Date.now();
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it('lists a finished film by what its encode laid down, and says what it left out', async () => {
    leftOutNote = 'left out an overlay (couldn’t be read)';
    soundLineNote = 'raised 1 sound-only line';
    refs = { shots: [{ url: '/shot.png' }] };
    const queue = createCutRenderQueue(deps());
    await queue.add({
      label: 'Film',
      filename: 'rae-film',
      request: { shots: [{ ...shots[0]!, pipUrl: '/gone.png' }] },
      userId: null,
    });
    await queue.idle();
    // Read back from disk: it is kept so.
    const [done] = await createCutRenderQueue(deps()).list();
    assert.deepEqual(done!.adultRefs, refs);
    assert.equal(cutRenderLeftOutNote(done!), leftOutNote);
    assert.equal(cutRenderSoundNote(done!), soundLineNote);
    assert.match(String(notices[0]?.body), /The film left out an overlay/);
  });

  it('renders what was lined up, from its snapshot, and keeps the film to download', async () => {
    const queue = createCutRenderQueue(deps());
    const entry = await queue.add({
      label: 'Vertical social',
      filename: 'rae-film',
      request: { shots, resolution: '1080x1920' },
      userId: null,
      origin: 'http://127.0.0.1:47933',
    });
    await queue.idle();
    const [done] = await queue.list();
    assert.equal(done!.status, 'done');
    assert.equal(done!.extension, 'mp4');
    assert.equal(started[0]!.resolution, '1080x1920');
    assert.equal(started[0]!.requestOrigin, 'http://127.0.0.1:47933');
    const film = await queue.filePath(entry.id, 'film');
    assert.equal(fs.readFileSync(film!, 'utf8'), 'film bytes');
    // Moved out of film-output (whose own sweep removes films after a day), snapshot gone.
    assert.equal(fs.existsSync(path.join(dataDir, 'film-output', 'job1.mp4')), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'cut-renders', `${entry.id}.json`)), false);
    assert.equal(jobs.size, 0);
    // Said by the server, page open or not (stage 1: "done" notices come from the server).
    assert.deepEqual(
      notices.map(({ key, title, tone }) => ({ key, title, tone })),
      [{ key: `render:${entry.id}`, title: 'Vertical social is rendered', tone: 'success' }]
    );
  });

  it('a new server process finds the queue, and starts an interrupted render again', async () => {
    const first = createCutRenderQueue(deps());
    busy = true; // waits behind another encode
    const entry = await first.add({ label: 'Master', filename: 'm', request: { shots }, userId: null });
    // As a crash would leave it: marked running in the file.
    const index = path.join(dataDir, 'cut-renders', 'queue.json');
    const stored = JSON.parse(fs.readFileSync(index, 'utf8')) as Array<Record<string, unknown>>;
    stored[0]!.status = 'running';
    fs.writeFileSync(index, JSON.stringify(stored));
    first.close();
    await first.idle();
    busy = false;
    const second = createCutRenderQueue(deps());
    const [again] = await second.list();
    assert.equal(again!.id, entry.id);
    await second.idle();
    assert.equal((await second.get(entry.id))!.status, 'done');
  });

  it('a stuck encode that was ended fails its render, and the next one goes on (#756)', async () => {
    fail = 'ffmpeg stopped making progress';
    const queue = createCutRenderQueue(deps());
    const first = await queue.add({ label: 'A', filename: 'a', request: { shots }, userId: null });
    const second = await queue.add({ label: 'B', filename: 'b', request: { shots }, userId: null });
    while ((await queue.get(first.id))!.status !== 'error') {
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    fail = '';
    await queue.idle();
    assert.equal((await queue.get(second.id))!.status, 'done');
  });

  it('a failed encode says why; removing takes the files too; a running one stays', async () => {
    fail = 'ffmpeg exited 1';
    const queue = createCutRenderQueue(deps());
    const entry = await queue.add({ label: 'X', filename: 'x', request: { shots }, userId: null });
    await queue.idle();
    const failed = await queue.get(entry.id);
    assert.equal(failed!.status, 'error');
    assert.equal(failed!.error, 'ffmpeg exited 1');
    assert.equal(notices.at(-1)?.key, `render:${entry.id}`);
    assert.equal(notices.at(-1)?.tone, 'danger');
    assert.equal(await queue.remove(entry.id), 'removed');
    assert.deepEqual(await queue.list(), []);

    fail = '';
    busy = true;
    const waiting = await queue.add({ label: 'Y', filename: 'y', request: { shots }, userId: null });
    assert.equal(await queue.remove(waiting.id), 'removed');
    assert.equal(fs.existsSync(path.join(dataDir, 'cut-renders', `${waiting.id}.json`)), false);
    busy = false;
  });

  it('the Storage page clears only finished renders past their week', async () => {
    let now = Date.UTC(2026, 11, 1);
    clock = () => now;
    const queue = createCutRenderQueue(deps());
    const old = await queue.add({ label: 'Old', filename: 'o', request: { shots }, userId: null });
    await queue.idle();
    now += 8 * 24 * 60 * 60 * 1000;
    const fresh = await queue.add({ label: 'New', filename: 'n', request: { shots }, userId: null });
    await queue.idle();
    busy = true;
    const waiting = await queue.add({ label: 'W', filename: 'w', request: { shots }, userId: null });
    const dir = path.join(dataDir, 'cut-renders');
    assert.deepEqual(await queue.pastWeek(), { renders: 1, bytes: 'film bytes'.length, files: 1 });
    // Measuring removes nothing.
    assert.equal(fs.existsSync(path.join(dir, `${old.id}.mp4`)), true);
    assert.deepEqual(await queue.clearPastWeek(), {
      renders: 1,
      bytes: 'film bytes'.length,
      files: 1,
    });
    assert.equal(fs.existsSync(path.join(dir, `${old.id}.mp4`)), false);
    assert.equal(await queue.get(old.id), null);
    // Under a week old, and waiting: both stay, with their files.
    assert.equal((await queue.get(fresh.id))!.status, 'done');
    assert.equal(fs.existsSync(path.join(dir, `${fresh.id}.mp4`)), true);
    assert.equal((await queue.get(waiting.id))!.status, 'waiting');
    assert.equal(fs.existsSync(path.join(dir, `${waiting.id}.json`)), true);
    assert.deepEqual(await queue.pastWeek(), { renders: 0, bytes: 0, files: 0 });
    queue.close();
    busy = false;
  });

  it('a finished render keeps the sound-only raise note an in-page render shows (#313)', async () => {
    soundLineNote =
      'raised 2 sound-only lines to sit just under the spoken lines (−13.9 LUFS): 1 limited; 1 not raised: 1 too quiet';
    const queue = createCutRenderQueue(deps());
    const entry = await queue.add({ label: 'Film', filename: 'f', request: { shots }, userId: null });
    await queue.idle();
    const done = await queue.get(entry.id);
    assert.equal(done!.status, 'done');
    assert.equal(cutRenderSoundNote(done!), soundLineNote);
    // Kept through a restart: a new process reads it back from queue.json.
    queue.close();
    const again = await createCutRenderQueue(deps()).get(entry.id);
    assert.equal(cutRenderSoundNote(again!), soundLineNote);

    // No sound-only line: nothing to show, and the entry reads as before.
    soundLineNote = undefined;
    const fresh = createCutRenderQueue(deps());
    const plain = await fresh.add({ label: 'P', filename: 'p', request: { shots }, userId: null });
    await fresh.idle();
    const plainDone = await fresh.get(plain.id);
    assert.equal(plainDone!.progress, CUT_RENDER_READY);
    assert.equal(cutRenderSoundNote(plainDone!), null);
  });

  it('keeps both renders when two are added at the same moment (#969)', async () => {
    busy = true;
    const queue = createCutRenderQueue(deps());
    const [a, b] = await Promise.all([
      queue.add({ label: 'A', filename: 'a', request: { shots }, userId: null }),
      queue.add({ label: 'B', filename: 'b', request: { shots }, userId: null }),
    ]);
    const entries = await queue.list();
    assert.deepEqual(
      entries.map(entry => entry.id).sort(),
      [a.id, b.id].sort()
    );
    queue.close();
    busy = false;
  });

  it('keeps a render’s done state when it finishes while another is being added (#969)', async () => {
    const queue = createCutRenderQueue(deps());
    const first = await queue.add({ label: 'First', filename: 'first', request: { shots }, userId: null });
    // Let the first render start before adding the second.
    while ((await queue.get(first.id))?.status !== 'running') {
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    const fsp = fs.promises;
    const realWriteFile = fsp.writeFile;
    let releaseSecondWrite!: () => void;
    let secondWriteEntered!: () => void;
    const secondEntered = new Promise<void>(resolve => {
      secondWriteEntered = resolve;
    });
    const gate = new Promise<void>(resolve => {
      releaseSecondWrite = resolve;
    });
    let paused = false;
    fsp.writeFile = (async (...args: Parameters<typeof fsp.writeFile>) => {
      const target = String(args[0]);
      if (!paused && target.endsWith('.json') && !target.endsWith('queue.json.tmp')) {
        paused = true;
        secondWriteEntered();
        await gate;
      }
      return realWriteFile.apply(fsp, args);
    }) as typeof fsp.writeFile;
    try {
      const addingSecond = queue.add({
        label: 'Second',
        filename: 'second',
        request: { shots },
        userId: null,
      });
      await secondEntered;
      // Wait for the first render to finish while the second add is suspended on its snapshot write.
      while ((await queue.get(first.id))?.status !== 'done') {
        await new Promise(resolve => setTimeout(resolve, 2));
      }
      releaseSecondWrite();
      const second = await addingSecond;
      assert.equal((await queue.get(first.id))?.status, 'done');
      assert.ok(await queue.get(second.id));
    } finally {
      fsp.writeFile = realWriteFile;
      queue.close();
      await queue.idle();
    }
  });

  for (const [label, answer] of [
    ['allowed', null],
    ['refused', 'account is disabled'],
  ] as const) {
    it(`render removed while account lookup waits (${label}): no start and no notice (#997)`, async () => {
      let release!: (value: string | null) => void;
      let startedLookup!: () => void;
      const lookupStarted = new Promise<void>(resolve => {
        startedLookup = resolve;
      });
      const gate = new Promise<string | null>(resolve => {
        release = resolve;
      });
      const base = deps();
      const beforeStarts = started.length;
      const beforeNotices = notices.length;
      const queue = createCutRenderQueue({
        ...base,
        refusal: () => {
          startedLookup();
          return gate;
        },
      });
      const entry = await queue.add({
        label: 'Gone',
        filename: 'gone',
        request: { shots },
        userId: null,
      });
      await lookupStarted;
      await queue.remove(entry.id);
      release(answer);
      await queue.idle();
      assert.equal(started.length, beforeStarts, 'must not start a removed render');
      assert.equal(notices.length, beforeNotices, 'must not notify for a removed render');
    });
  }

  it('encoder becomes busy while account lookup waits: starts only once free (#997)', async () => {
    let release!: (value: string | null) => void;
    let startedLookup!: () => void;
    const lookupStarted = new Promise<void>(resolve => {
      startedLookup = resolve;
    });
    const gate = new Promise<string | null>(resolve => {
      release = resolve;
    });
    let calls = 0;
    const base = deps();
    const beforeStarts = started.length;
    const queue = createCutRenderQueue({
      ...base,
      refusal: () => {
        calls += 1;
        if (calls === 1) {
          startedLookup();
          return gate;
        }
        return null;
      },
    });
    await queue.add({ label: 'Wait', filename: 'wait', request: { shots }, userId: null });
    await lookupStarted;
    busy = true;
    release(null);
    // Give pump a tick to see busy = true and enter its poll wait.
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(started.length, beforeStarts, 'must not start while busy');
    busy = false;
    await queue.idle();
    assert.equal(started.length, beforeStarts + 1, 'starts once free');
  });
});
