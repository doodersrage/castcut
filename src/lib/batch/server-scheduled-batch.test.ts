import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import * as realBatch from './scheduled-batch';

/** Prompt Studio has the Adult generator, Castcut doesn't. */
let hasAdultGenerator = false;
mock.module('./scheduled-batch', {
  namedExports: {
    ...realBatch,
    isRemovedBatchTarget: (target: 'nsfw-generator') =>
      !hasAdultGenerator && realBatch.isRemovedBatchTarget(target),
  },
});

describe('isServerScheduledBatchEnabled', async () => {
  const { isServerScheduledBatchEnabled } = await import('./server-scheduled-batch');
  it('turns on from stored overlay even when env is unset', () => {
    assert.equal(isServerScheduledBatchEnabled(true, undefined), true);
    assert.equal(isServerScheduledBatchEnabled(true, 'false'), true);
  });

  it('turns on from SERVER_SCHEDULED_BATCH=true when storage has no overlay', () => {
    assert.equal(isServerScheduledBatchEnabled(undefined, 'true'), true);
    assert.equal(isServerScheduledBatchEnabled(false, 'true'), true);
  });

  it('stays off unless stored overlay or env forces it', () => {
    assert.equal(isServerScheduledBatchEnabled(undefined, undefined), false);
    assert.equal(isServerScheduledBatchEnabled(false, 'false'), false);
  });
});

describe('the jobs of a server batch', () => {
  const before = process.env.PROMPT_DATA_DIR;
  let folder = '';
  afterEach(async () => {
    (await import('../sqlite/studio-db')).closeStudioDb();
    fs.rmSync(folder, { recursive: true, force: true });
    if (before === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = before;
  });
  const sent: { rating?: string }[] = [];
  let written = 0;
  mock.module('../server/own-call', {
    namedExports: {
      postOwnRoute: async () => {
        written += 1;
        return Response.json({ prompt: 'A woman by the window.' });
      },
    },
  });
  mock.module('../comfyui/client', {
    namedExports: {
      queueBatchToComfyUi: async (jobs: { rating?: string }[]) => {
        sent.push(...jobs);
        return { queued: 0, results: [] };
      },
    },
  });
  for (const [target, rating] of [
    ['nsfw-generator', 'explicit'],
    ['random-scene', undefined],
  ] as const) {
    it(`${target}: sent with the rating ${rating ?? 'none'}`, async () => {
      folder = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-server-batch-'));
      process.env.PROMPT_DATA_DIR = folder;
      sent.length = 0;
      hasAdultGenerator = target === 'nsfw-generator';
      const { runServerScheduledBatch } = await import('./server-scheduled-batch');
      await runServerScheduledBatch({ target, count: 2, autoQueueComfyUi: true } as never);
      assert.deepEqual(
        sent.map(job => job.rating),
        [rating, rating]
      );
    });
  }

  it('nsfw-generator in Castcut, which no longer has it: nothing written, sent or saved', async () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-server-batch-'));
    process.env.PROMPT_DATA_DIR = folder;
    sent.length = 0;
    written = 0;
    hasAdultGenerator = false;
    const { runServerScheduledBatch } = await import('./server-scheduled-batch');
    const { readServerStorage } = await import('../storage/server-storage');
    const job = { target: 'nsfw-generator', count: 2, autoQueueComfyUi: true } as const;
    const said = await runServerScheduledBatch(job).then(
      () => 'it ran',
      (error: Error) => error.message
    );
    assert.deepEqual([written, sent.length, readServerStorage('scheduled-batch')], [0, 0, null]);
    assert.match(said, /^It is set to the Adult generator, which was removed from Castcut/);
  });
});
