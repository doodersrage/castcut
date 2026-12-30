/** A queued Cut render asks for the current picture check. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { servicesAbsent } from '../server/absent-services-test-helper';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
servicesAbsent();

const load = createRequire(__filename);
const LIB = path.resolve(__dirname, '..');

type Copy = {
  db: typeof import('../sqlite/studio-db');
  held: typeof import('../sqlite/adult-held');
  queue: typeof import('./cut-render-queue-server');
  jobs: typeof import('../video/assemble-jobs');
};

/** The app's server modules, loaded once more. */
function newCopy(): Copy {
  for (const file of Object.keys(load.cache)) {
    if (file.startsWith(`${LIB}${path.sep}`)) delete load.cache[file];
  }
  // What the queue loads as it runs: loaded now.
  load('../gallery/adult-held-server');
  load('../adult/shared-lists-server');
  return {
    db: load('../sqlite/studio-db'),
    held: load('../sqlite/adult-held'),
    queue: load('./cut-render-queue-server'),
    jobs: load('../video/assemble-jobs'),
  };
}

const HELD = /withheld or not passed by the adult check/;
const file = { filename: 'a-take.png', subfolder: '', type: 'output' };
const shot = {
  url: '/api/comfyui/view?filename=a-take.png&subfolder=&type=output',
  title: 'A',
  kind: 'still' as const,
};

describe('a queued Cut render and the picture check', () => {
  const env = { data: process.env.PROMPT_DATA_DIR, ffmpeg: process.env.FFMPEG_PATH };
  let dir = '';
  let startUp: Copy;
  let routes: Copy;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-render-copies-'));
    process.env.PROMPT_DATA_DIR = dir;
    // No encoder: a render whose shots may leave ends at that, without encoding anything.
    process.env.FFMPEG_PATH = path.join(dir, 'no-ffmpeg');
    routes = newCopy();
    startUp = newCopy();
  });
  afterEach(() => {
    startUp.db.closeStudioDb();
    routes.db.closeStudioDb();
    for (const [name, was] of [
      ['PROMPT_DATA_DIR', env.data],
      ['FFMPEG_PATH', env.ffmpeg],
    ] as const) {
      if (was === undefined) delete process.env[name];
      else process.env[name] = was;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** One render through the queue: how it ended. */
  async function render(): Promise<string> {
    const queue = startUp.queue.createCutRenderQueue({
      dir: () => path.join(dir, 'cut-renders'),
      dataDir: () => dir,
      start: startUp.jobs.startFilmAssembleJob,
      job: startUp.jobs.getFilmAssembleJob,
      stems: () => null,
      refs: () => null,
      busy: () => false,
      forget: startUp.jobs.forgetFilmAssembleJob,
      pollMs: 5,
      now: () => Date.now(),
      refusal: () => null,
      notify: () => {},
    });
    const { id } = await queue.add({
      request: { shots: [shot] } as never,
      label: 'A film',
      filename: 'a-film.mp4',
      userId: null,
    });
    for (let tries = 0; tries < 400; tries += 1) {
      const entry = (await queue.list()).find(each => each.id === id);
      if (entry?.status === 'error') return entry.error ?? '';
      if (entry?.status === 'done') return '';
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('the render did not end');
  }

  it('asks for the current picture check: withheld', async () => {
    assert.doesNotMatch(await render(), HELD, 'nothing held yet');
    routes.held.recordAdultHeldPush(null, [
      { id: 'a-take', images: [file], adultCheck: { state: 'withheld', at: 1 } } as never,
    ]);
    assert.match(await render(), HELD);
  });

  it('asks for the current picture check: let go', async () => {
    routes.held.recordAdultHeldPush(null, [
      { id: 'a-take', images: [file], adultCheck: { state: 'pending', at: 1 } } as never,
    ]);
    assert.match(await render(), HELD);
    routes.held.liftAdultHolds(null, ['a-take'], routes.held.readAdultHeldRegister(null));
    assert.match(await render(), /ffmpeg is not available/);
  });
});
