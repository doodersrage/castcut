import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FilmAssembleJob, StartFilmAssembleInput } from '../video/assemble-jobs';
import { createCutRenderQueue, type CutRenderQueueDeps } from './cut-render-queue-server';
import { filmJobToRebuild } from '../video/film-job';
import { parseFilmAssembleRequest } from '../video/assemble-request';
import { CUT_RENDER_READY, cutRenderSoundNote } from './cut-render-queue';

const shots = [{ url: '/a.png', title: 'A', kind: 'still' as const }];

describe('cut render queue on the server', () => {
  let dataDir = '';
  let jobs: Map<string, FilmAssembleJob>;
  let started: StartFilmAssembleInput[];
  let busy = false;
  let fail = '';
  let soundLineNote: string | undefined;
  let notices: Array<{ key: string; title: string; tone: string; owner?: string | null }> = [];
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
        });
      }, 1);
      return { id };
    },
    job: id => jobs.get(id) ?? null,
    stems: () => null,
    busy: () => busy,
    forget: id => void jobs.delete(id),
    pollMs: 5,
    now: () => clock(),
    notify: notice => void notices.push(notice),
  });

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-cut-renders-'));
    jobs = new Map();
    started = [];
    busy = false;
    fail = '';
    soundLineNote = undefined;
    notices = [];
    clock = () => Date.now();
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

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

  it('keeps the job that made a render beside it, and lines the film up again from it (item 5)', async () => {
    const queue = createCutRenderQueue(deps());
    const entry = await queue.add({
      label: 'Vertical social',
      filename: 'rae-film',
      // As the route reads it.
      request: parseFilmAssembleRequest(
        { shots, resolution: '1080x1920', credits: ['Rae'] },
        { requestOrigin: 'http://192.168.1.20:47832', userId: null }
      )!,
      userId: null,
      origin: 'http://192.168.1.20:47832',
    });
    await queue.idle();
    const done = await queue.get(entry.id);
    assert.equal(done!.hasJob, true);
    const jobFile = path.join(dataDir, 'cut-renders', `${entry.id}-job.json`);
    assert.doesNotMatch(fs.readFileSync(jobFile, 'utf8'), /192\.168|requestOrigin|userId/);
    const record = await queue.job(entry.id);
    assert.deepEqual(record?.job.shots, shots);
    assert.equal(record?.job.resolution, '1080x1920');
    // Rebuilt: the same request the first render ran with, for this address and asker.
    const again = await queue.add({
      label: 'Film, rebuilt',
      filename: 'rae-film',
      request: filmJobToRebuild(record!, { requestOrigin: 'http://127.0.0.1:47933', userId: null }),
      userId: null,
      origin: 'http://127.0.0.1:47933',
    });
    await queue.idle();
    assert.equal((await queue.get(again.id))!.status, 'done');
    const { requestOrigin: _a, keepAs: _none, ...first } = started[0]!;
    const { requestOrigin: _b, keepAs, ...second } = started[1]!;
    assert.equal(keepAs, null);
    assert.deepEqual(second, JSON.parse(JSON.stringify(first)));
    // Removing the render takes its job with it.
    assert.equal(await queue.remove(entry.id), 'removed');
    assert.equal(fs.existsSync(jobFile), false);
    assert.equal(await queue.job(entry.id), null);
  });

  it('a render from before jobs were kept, or one that failed, has none', async () => {
    fail = 'ffmpeg exited 1';
    const queue = createCutRenderQueue(deps());
    const entry = await queue.add({ label: 'X', filename: 'x', request: { shots }, userId: null });
    await queue.idle();
    assert.equal((await queue.get(entry.id))!.hasJob, undefined);
    assert.equal(await queue.job(entry.id), null);
    fail = '';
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
    // The film and the job it was made from (film-job.ts) are counted and go together.
    const jobBytes = fs.statSync(path.join(dir, `${old.id}-job.json`)).size;
    const pastWeek = { renders: 1, bytes: 'film bytes'.length + jobBytes, files: 2 };
    assert.deepEqual(await queue.pastWeek(), pastWeek);
    // Measuring removes nothing.
    assert.equal(fs.existsSync(path.join(dir, `${old.id}.mp4`)), true);
    assert.deepEqual(await queue.clearPastWeek(), pastWeek);
    assert.equal(fs.existsSync(path.join(dir, `${old.id}.mp4`)), false);
    assert.equal(fs.existsSync(path.join(dir, `${old.id}-job.json`)), false);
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
});
