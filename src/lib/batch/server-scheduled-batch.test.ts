import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isServerScheduledBatchEnabled } from './server-scheduled-batch';

describe('isServerScheduledBatchEnabled', () => {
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

describe('the scheduled batch writes its prompts in-process (#171)', () => {
  const saved = { ...process.env };
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  const restore = () => {
    globalThis.fetch = realFetch;
    for (const key of ['PROMPT_NSFW_GENERATOR_ENABLED', 'PROMPT_DATA_DIR', 'LLM_ENABLED']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
  const watchFetch = () => {
    asked.length = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      asked.push(String(input));
      throw new Error('no network in this test');
    }) as typeof fetch;
  };

  it('never asks its own routes, and the adult step stays off where the adult generator is off', async () => {
    try {
      watchFetch();
      delete process.env.PROMPT_DATA_DIR;
      delete process.env.PROMPT_NSFW_GENERATOR_ENABLED;
      const { runServerScheduledBatch } = await import('./server-scheduled-batch');
      await assert.rejects(
        runServerScheduledBatch({ target: 'nsfw-generator', count: 1, autoQueueComfyUi: false }),
        /Adult generator is not enabled/
      );
      await runServerScheduledBatch({ target: 'random-scene', count: 1, autoQueueComfyUi: false }).catch(
        () => null
      );
      await runServerScheduledBatch({ target: 'topics', count: 1, autoQueueComfyUi: false }).catch(
        () => null
      );
      assert.deepEqual(
        // The LLM is asked (and fails here); the app's own prompt routes never are.
        asked.filter(url =>
          ['/api/topics/batch', '/api/random-scene', '/api/nsfw-generate'].includes(
            new URL(url).pathname
          )
        ),
        [],
        'no call to the app’s own routes'
      );
    } finally {
      restore();
    }
  });
});
