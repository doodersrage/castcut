import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import type { LastFailedQueuePayload } from './last-failed-queue';

let stored: unknown = null;
const readBrowserValue = mock.fn(<T>(): T | null => stored as T | null);
const writeBrowserValue = mock.fn((_key: string, value: unknown) => {
  stored = value;
});
const removeBrowserKey = mock.fn((_key: string) => {
  stored = null;
});
mock.module('../storage/browser-storage', {
  namedExports: { readBrowserValue, writeBrowserValue, removeBrowserKey },
});

function installWindowStub(): { dispatched: Event[] } {
  const dispatched: Event[] = [];
  const win = {
    dispatchEvent(event: Event) {
      dispatched.push(event);
      return true;
    },
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  return { dispatched };
}

afterEach(() => {
  stored = null;
  delete (globalThis as { window?: unknown }).window;
  readBrowserValue.mock.resetCalls();
  writeBrowserValue.mock.resetCalls();
  removeBrowserKey.mock.resetCalls();
});

describe('last-failed-queue', async () => {
  const {
    LAST_FAILED_QUEUE_KEY,
    RETRY_LAST_FAILED_QUEUE_EVENT,
    saveLastFailedQueue,
    loadLastFailedQueue,
    clearLastFailedQueue,
    requestRetryLastFailedQueue,
    listenRetryLastFailedQueue,
    retryLastFailedQueueOnce,
    RETRY_PENDING_MS,
    retryLastFailedQueue,
  } = await import('./last-failed-queue');

  describe('saveLastFailedQueue', () => {
    it('is a no-op when window is undefined (SSR guard)', () => {
      saveLastFailedQueue({ prompt: 'a prompt' });
      assert.equal(writeBrowserValue.mock.calls.length, 0);
    });

    it('is a no-op when the prompt is blank', () => {
      installWindowStub();
      saveLastFailedQueue({ prompt: '   ' });
      assert.equal(writeBrowserValue.mock.calls.length, 0);
    });

    it('trims the prompt and stamps savedAt', () => {
      installWindowStub();
      const before = Date.now();
      saveLastFailedQueue({ prompt: '  a prompt  ', model: 'flux' });
      const saved = stored as LastFailedQueuePayload;
      assert.equal(saved.prompt, 'a prompt');
      assert.equal(saved.model, 'flux');
      assert.ok(saved.savedAt >= before);
      assert.equal(writeBrowserValue.mock.calls[0]!.arguments[0], LAST_FAILED_QUEUE_KEY);
    });
  });

  describe('loadLastFailedQueue', () => {
    it('returns null when window is undefined (SSR guard)', () => {
      stored = { prompt: 'x' };
      assert.equal(loadLastFailedQueue(), null);
    });

    it('returns null when nothing is stored', () => {
      installWindowStub();
      stored = null;
      assert.equal(loadLastFailedQueue(), null);
    });

    it('returns null when the stored prompt is blank/missing', () => {
      installWindowStub();
      stored = { prompt: '   ' };
      assert.equal(loadLastFailedQueue(), null);
    });

    it('round-trips a saved payload, trimming the prompt', () => {
      installWindowStub();
      stored = { prompt: '  hi  ', model: 'flux', savedAt: 42 };
      const loaded = loadLastFailedQueue();
      assert.equal(loaded?.prompt, 'hi');
      assert.equal(loaded?.model, 'flux');
      assert.equal(loaded?.savedAt, 42);
    });

    it('defaults savedAt to now when the stored value is not a number', () => {
      installWindowStub();
      const before = Date.now();
      stored = { prompt: 'hi', savedAt: 'not-a-number' };
      const loaded = loadLastFailedQueue();
      assert.ok(typeof loaded?.savedAt === 'number' && loaded.savedAt >= before);
    });
  });

  describe('clearLastFailedQueue', () => {
    it('removes the stored key', () => {
      stored = { prompt: 'x' };
      clearLastFailedQueue();
      assert.equal(removeBrowserKey.mock.calls[0]!.arguments[0], LAST_FAILED_QUEUE_KEY);
    });
  });

  describe('requestRetryLastFailedQueue', () => {
    it('is a no-op when window is undefined (SSR guard)', () => {
      assert.doesNotThrow(() => requestRetryLastFailedQueue());
    });

    it('with the tray listening: dispatches the retry event on window', () => {
      const win = new EventTarget();
      Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
      const dispatched: string[] = [];
      win.addEventListener(RETRY_LAST_FAILED_QUEUE_EVENT, event => dispatched.push(event.type));
      const runs: number[] = [];
      const stop = listenRetryLastFailedQueue(() => runs.push(1));
      try {
        requestRetryLastFailedQueue();
        assert.deepEqual(dispatched, [RETRY_LAST_FAILED_QUEUE_EVENT]);
        assert.equal(runs.length, 1);
      } finally {
        stop();
      }
    });
  });

  describe('a Retry pressed before the tray listens', () => {
    const listen = (runs: number[], now: number, onExpired?: () => void) =>
      listenRetryLastFailedQueue(() => runs.push(now), { now, onExpired });

    it('is not lost: it runs once when the tray listens, never twice', () => {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: new EventTarget(),
      });
      requestRetryLastFailedQueue(1_000);
      const runs: number[] = [];
      listen(runs, 1_400)();
      assert.equal(runs.length, 1);
      // Listening again (a remount) does not run it a second time.
      listen(runs, 1_500)();
      assert.equal(runs.length, 1);
    });

    it('two presses before the tray listens are one retry', () => {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: new EventTarget(),
      });
      requestRetryLastFailedQueue(1_000);
      requestRetryLastFailedQueue(1_200);
      const runs: number[] = [];
      listen(runs, 1_500)();
      assert.equal(runs.length, 1);
    });

    it('one pressed long before the tray listens is not run, and is reported', () => {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: new EventTarget(),
      });
      requestRetryLastFailedQueue(1_000);
      const runs: number[] = [];
      let expired = 0;
      listen(runs, 1_000 + RETRY_PENDING_MS + 1, () => (expired += 1))();
      assert.equal(runs.length, 0);
      assert.equal(expired, 1);
      // Reported once: a later listen hears nothing.
      listen(runs, 1_000 + RETRY_PENDING_MS + 2, () => (expired += 1))();
      assert.equal(expired, 1);
    });

    it('one handed over in time is not reported as expired', () => {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: new EventTarget(),
      });
      requestRetryLastFailedQueue(1_000);
      const runs: number[] = [];
      let expired = 0;
      listen(runs, 1_500, () => (expired += 1))();
      assert.deepEqual([runs.length, expired], [1, 0]);
    });
  });

  describe('overlapping presses', () => {
    it('a retry that fails releases the guard: the next press requeues again', async () => {
      let requeues = 0;
      const run = () => {
        requeues += 1;
        return Promise.reject(new Error('ComfyUI refused the job'));
      };
      const first = retryLastFailedQueueOnce(run);
      assert.ok(first);
      await assert.rejects(first, /ComfyUI refused the job/);
      const second = retryLastFailedQueueOnce(run);
      assert.ok(second, 'a new press is not blocked by the failed one');
      await assert.rejects(second, /ComfyUI refused the job/);
      assert.equal(requeues, 2);
    });

    it('two presses while the tray listens start exactly one requeue', async () => {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: new EventTarget(),
      });
      let requeues = 0;
      let finish: () => void = () => {};
      const run = () => {
        requeues += 1;
        return new Promise<{ ok: boolean; message: string }>(resolve => {
          finish = () => resolve({ ok: true, message: 'Retried last failed queue.' });
        });
      };
      const busy: boolean[] = [];
      // As SystemTray's handler: run once, or hear that one is running.
      const stop = listenRetryLastFailedQueue(() => {
        busy.push(retryLastFailedQueueOnce(run) === null);
      });
      try {
        requestRetryLastFailedQueue();
        requestRetryLastFailedQueue();
        assert.equal(requeues, 1);
        assert.deepEqual(busy, [false, true]);
        // Once it is done, a new press retries again.
        finish();
        await new Promise(resolve => setTimeout(resolve, 0));
        requestRetryLastFailedQueue();
        assert.equal(requeues, 2);
        finish();
        await new Promise(resolve => setTimeout(resolve, 0));
      } finally {
        stop();
      }
    });
  });

  describe('retryLastFailedQueue', () => {
    it('returns a not-ok result immediately when there is nothing to retry', async () => {
      // No window (or window with nothing stored) means loadLastFailedQueue()
      // returns null, so this returns before either of the function's two
      // `await import(...)` branches (./gallery-db-store, ./comfyui-requeue)
      // are ever reached. Those branches use call-time dynamic imports that
      // node:test's mock.module() cannot intercept (the same limitation
      // documented in gallery-warmup.test.ts and first-run-setup.test.ts),
      // and letting them run for real would mean exercising the full,
      // heavyweight ComfyUI-queueing pipeline against a server that doesn't
      // exist in this environment — out of scope for a unit test of this
      // module. Only this dependency-free early return is covered here.
      const result = await retryLastFailedQueue();
      assert.deepEqual(result, { ok: false, message: 'No failed queue to retry.' });
    });
  });
});
