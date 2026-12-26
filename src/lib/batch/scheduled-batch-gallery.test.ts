/**
 * A scheduled batch while the picture check records can't be read: its takes are in the Gallery all
 * the same; when they can't be stored at all, a notice says how many. Made-up prompts and jobs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const KEYS = ['PROMPT_DATA_DIR', 'PROMPT_AUTH_ENABLED', 'COMFYUI_API_URL', 'PORT'] as const;
const SAVED = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
const COMFY = 'http://127.0.0.1:8188';
const realFetch = globalThis.fetch;

describe('a scheduled batch and its Gallery rows', async () => {
  const { closeStudioDb, getStudioDb } = await import('../sqlite/studio-db');
  const { kvScopeForUser } = await import('../sqlite/kv');
  const { resetAdultHeldRegisterCache } = await import('../sqlite/adult-held');
  const { readServerNotices } = await import('../sqlite/server-notices');
  const { runServerScheduledBatch } = await import('./server-scheduled-batch');
  let tempDir = '';
  let jobs = 0;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-batch-rows-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.PROMPT_AUTH_ENABLED = 'false';
    process.env.COMFYUI_API_URL = COMFY;
    process.env.PORT = '45874';
    closeStudioDb();
    resetAdultHeldRegisterCache();
    jobs = 0;
    // The app's own routes and ComfyUI, both made up: nothing real is called.
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      if (url.pathname === '/api/random-scene') {
        return Response.json({ prompt: 'a lighthouse on a cliff at dusk' });
      }
      if (url.pathname === '/prompt') return Response.json({ prompt_id: `job-${(jobs += 1)}` });
      return Response.json({});
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    closeStudioDb();
    resetAdultHeldRegisterCache();
    for (const key of KEYS) {
      if (SAVED[key] === undefined) delete process.env[key];
      else process.env[key] = SAVED[key];
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const run = () =>
    runServerScheduledBatch({ target: 'random-scene' as never, count: 2, autoQueueComfyUi: true });
  const unreadable = () => {
    getStudioDb()
      .prepare(
        "INSERT INTO kv (scope, key, json, updated_at) VALUES (?, 'adult-held-register', 'not json', 1)"
      )
      .run(kvScopeForUser(null));
    resetAdultHeldRegisterCache();
  };
  const jobsInGallery = () =>
    (
      getStudioDb().prepare('SELECT prompt_id FROM gallery_entries ORDER BY prompt_id').all() as {
        prompt_id: string;
      }[]
    ).map(row => row.prompt_id);
  const said = () =>
    readServerNotices({ owner: null })
      .notices.filter(notice => notice.key.startsWith('scheduled-batch-not-in-gallery:'))
      .map(notice => notice.title);

  it('the records can be read: its takes are in the Gallery', async () => {
    assert.equal((await run()).queued, 2);
    assert.deepEqual(jobsInGallery(), ['job-1', 'job-2']);
    assert.deepEqual(said(), []);
  });

  it('the records can’t be read: its takes are in the Gallery all the same', async () => {
    unreadable();
    assert.equal((await run()).queued, 2);
    assert.deepEqual(jobsInGallery(), ['job-1', 'job-2']);
    assert.deepEqual(said(), []);
  });

  it('the records aren’t known just now and most takes are culled: the run ends, every row stays', async () => {
    unreadable();
    mock.module('../best-of-n/vision-server', {
      namedExports: {
        runServerPostQueueVisionCull: async ({ promptIds }: { promptIds: string[] }) => ({
          culledPromptIds: promptIds.slice(1),
          keptCandidates: [{ prompt: 'a lighthouse on a cliff at dusk' }],
        }),
      },
    });
    const { writeServerStorage } = await import('../storage/server-storage');
    writeServerStorage('scheduled-batch', { profile: { bestOfN: 2, bestOfNVision: true } });
    const result = await runServerScheduledBatch({
      target: 'random-scene' as never,
      count: 1,
      autoQueueComfyUi: true,
    });
    assert.equal(result.prompts.length, 1);
    assert.deepEqual(jobsInGallery(), ['job-1', 'job-2']);
  });

  it('the rows can’t be stored either: said, with the count', async () => {
    unreadable();
    getStudioDb().exec(
      "CREATE TRIGGER no_rows BEFORE INSERT ON gallery_entries BEGIN SELECT RAISE(ABORT, 'test: no room'); END"
    );
    assert.equal((await run()).queued, 2);
    assert.deepEqual(jobsInGallery(), []);
    assert.deepEqual(said(), ['2 scheduled batch pictures are not in the Gallery']);
  });
});
