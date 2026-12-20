/**
 * Issue #142: the Director's video read is a background job its page polls. A read nobody asks
 * after any more (the page went away) is stopped — its signal aborts, which takes its DWPose
 * prompt off ComfyUI's queue — and the job records that it was cancelled. One still asked after
 * runs on.
 */

import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
// Never a real ComfyUI: a dead port, should a read ever reach past the test's own.
process.env.COMFYUI_API_URL = 'http://127.0.0.1:9';

type Module = typeof import('./video-pose-server');
let startVideoPoseJob: Module['startVideoPoseJob'];
let getVideoPoseJob: Module['getVideoPoseJob'];
before(async () => {
  ({ startVideoPoseJob, getVideoPoseJob } = await import('./video-pose-server'));
});

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A read that waits until it is aborted (or released). */
function heldRead() {
  const seen: { signal?: AbortSignal } = {};
  let release: () => void = () => undefined;
  const read = (input: { signal?: AbortSignal }) => {
    seen.signal = input.signal;
    return new Promise<never>((resolve, reject) => {
      input.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
      release = () => resolve({ frames: [] } as never);
    });
  };
  return { seen, read: read as never, release: () => release() };
}

describe('the Director video read nobody waits for (issue #142)', () => {
  it('is stopped and recorded as cancelled when its page stops asking', async () => {
    const held = heldRead();
    const job = startVideoPoseJob({ video: new Uint8Array(4) }, { read: held.read, unwatchedMs: 200 });
    await sleep(600);
    assert.equal(held.seen.signal?.aborted, true);
    assert.equal(getVideoPoseJob(job.id)?.status, 'cancelled');
  });

  it('runs on while its page keeps asking', async () => {
    const held = heldRead();
    const job = startVideoPoseJob({ video: new Uint8Array(4) }, { read: held.read, unwatchedMs: 200 });
    for (let i = 0; i < 8; i++) {
      await sleep(75);
      assert.equal(getVideoPoseJob(job.id)?.status, 'running');
    }
    assert.equal(held.seen.signal?.aborted, false);
    held.release();
    await sleep(20);
    assert.equal(getVideoPoseJob(job.id)?.status, 'completed');
  });

  it('runs on for a page that asks only about once a minute (a throttled background tab)', async () => {
    mock.timers.enable({ apis: ['setInterval', 'Date'] });
    try {
      const held = heldRead();
      // The real limit (VIDEO_POSE_UNWATCHED_MS, 3 minutes).
      const job = startVideoPoseJob({ video: new Uint8Array(4) }, { read: held.read });
      for (let minute = 1; minute <= 10; minute++) {
        mock.timers.tick(61_000);
        assert.equal(getVideoPoseJob(job.id)?.status, 'running', `minute ${minute}`);
      }
      assert.equal(held.seen.signal?.aborted, false);
      // Then the page goes: stopped once nobody has asked for over 3 minutes.
      mock.timers.tick(3 * 60_000 + 20_000);
      await Promise.resolve();
      assert.equal(held.seen.signal?.aborted, true);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(getVideoPoseJob(job.id)?.status, 'cancelled');
    } finally {
      mock.timers.reset();
    }
  });
});
