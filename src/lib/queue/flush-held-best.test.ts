/**
 * #1130: flushHeldBestJobs uses navigator.locks (with remove-before-send + restore-on-failure
 * fallback without locks), keeps failed jobs in the held list, preserves failure reasons, and
 * never swallows errors behind "Flushed 0".
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

const removed: string[] = [];
const restored: unknown[][] = [];
let postResult: { ok: boolean; promptId?: string; error?: string; clientId?: string; comfyUrl?: string; releaseLiveSocket: () => void } = {
  ok: true,
  promptId: 'p1',
  clientId: 'c1',
  comfyUrl: 'http://127.0.0.1:8188',
  releaseLiveSocket: () => undefined,
};
let postCalls = 0;

mock.module('@/lib/comfyui/queue-request', {
  namedExports: {
    postComfyUiPrompt: async () => {
      postCalls += 1;
      return postResult;
    },
  },
});

mock.module('@/lib/queue/vram-queue-guard', {
  namedExports: {
    guardQueueQualityForVram: async () => ({ runtime: undefined }),
  },
});

mock.module('@/lib/gallery/comfyui-gallery', {
  namedExports: {
    loadComfyGallery: () => [],
  },
});

mock.module('@/lib/gallery/comfyui-gallery-client', {
  namedExports: {
    registerComfyGalleryJob: () => undefined,
  },
});

mock.module('@/lib/gallery/comfyui-gallery-poller', {
  namedExports: {
    scheduleComfyGalleryPoll: async () => undefined,
  },
});

mock.module('@/lib/queue/held-max-queue', {
  namedExports: {
    heldJobRegistration: () => ({ prompt: 'a portrait', tool: 'image' }),
    heldMaxFlushStatus: (flushed: number, dropped: number) =>
      `Flushed ${flushed}${dropped ? `, dropped ${dropped}` : ''}.`,
    notifyHeldMaxDropped: () => undefined,
    removeHeldMaxJob: (id: string) => {
      removed.push(id);
    },
    restoreClearedHeldMaxJobs: (jobs: unknown[]) => {
      restored.push(jobs);
      return 'ok';
    },
  },
});

const job = {
  id: 'h1',
  kind: 'generate' as const,
  label: 'Portrait',
  prompt: 'a portrait',
  negativePrompt: '',
  model: 'flux',
  tool: 'image' as const,
  qualityProfile: 'max' as const,
  params: {},
  createdAt: 1,
};

beforeEach(() => {
  removed.length = 0;
  restored.length = 0;
  postCalls = 0;
  postResult = {
    ok: true,
    promptId: 'p1',
    clientId: 'c1',
    comfyUrl: 'http://127.0.0.1:8188',
    releaseLiveSocket: () => undefined,
  };
});

describe('flushHeldBestJobs (#1130)', () => {
  it('two tabs with navigator.locks: skips when another tab holds the lock', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        locks: {
          request: async (_name: string, _opts: unknown, cb: (lock: object | null) => Promise<unknown>) =>
            cb(null),
        },
      },
    });
    const { flushHeldBestJobs } = await import('./flush-held-best');
    const res = await flushHeldBestJobs([job]);
    assert.equal(res.skipped, true);
    assert.equal(postCalls, 0);
    assert.equal(removed.length, 0);
  });

  it('failure with lock keeps job in list and reports error flag + reason', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        locks: {
          request: async (_name: string, _opts: unknown, cb: (lock: object | null) => Promise<unknown>) =>
            cb({ name: 'castcut-held-best-flush' }),
        },
      },
    });
    postResult = {
      ok: false,
      error: 'ComfyUI returned 500',
      releaseLiveSocket: () => undefined,
    };
    const seen: Array<[string | null, boolean]> = [];
    const { flushHeldBestJobs } = await import('./flush-held-best');
    const res = await flushHeldBestJobs([job], {
      onStatus: (msg, isError) => seen.push([msg, Boolean(isError)]),
    });
    assert.equal(res.failed, 1);
    assert.equal(res.error, 'ComfyUI returned 500');
    assert.match(res.message, /ComfyUI returned 500/);
    assert.equal(removed.length, 0, 'failed job must stay in held list');
    assert.equal(seen.at(-1)?.[1], true, 'final status must be marked as error');
  });

  it('without navigator.locks: removes before send and restores on failure', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {},
    });
    postResult = {
      ok: false,
      error: 'offline',
      releaseLiveSocket: () => undefined,
    };
    const { flushHeldBestJobs } = await import('./flush-held-best');
    const res = await flushHeldBestJobs([job]);
    assert.equal(res.failed, 1);
    assert.deepEqual(removed, ['h1']);
    assert.equal(restored.length, 1);
    assert.equal((restored[0]?.[0] as { id: string }).id, 'h1');
  });
});
