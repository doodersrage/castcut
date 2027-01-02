/**
 * #1130: flushHeldBestJobs re-reads the stored list inside the lock and before each job, backs off
 * for 5 minutes on automatic retries after a failure, toasts once per job and reason, treats
 * result.held as "try later" (not an error), and handles Clear held mid-flush.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

let stored: Array<{
  id: string;
  kind: 'generate' | 'upscale' | 'refine' | 'moire';
  label: string;
  entryId?: string;
  prompt?: string;
  negativePrompt?: string;
  model?: string;
  tool?: 'image';
  qualityProfile: 'max';
  params?: Record<string, unknown>;
  createdAt: number;
}> = [];
const removed: string[] = [];
const restored: unknown[][] = [];
const toasts: Array<{ tone?: string; text: string }> = [];
let postCalls: string[] = [];
let postResult: {
  ok: boolean;
  promptId?: string;
  error?: string;
  clientId?: string;
  comfyUrl?: string;
  releaseLiveSocket: () => void;
} = {
  ok: true,
  promptId: 'p1',
  clientId: 'c1',
  comfyUrl: 'http://127.0.0.1:8188',
  releaseLiveSocket: () => undefined,
};
let onBeforePost: (() => void) | null = null;
let upscaleResult: { ok: boolean; held?: boolean; error?: string } = { ok: true, held: false };

mock.module('@/lib/app/toast', {
  namedExports: {
    pushAppToast: (input: { tone?: string; text: string }) => {
      toasts.push(input);
    },
  },
});

mock.module('@/lib/comfyui/queue-request', {
  namedExports: {
    postComfyUiPrompt: async (input: { prompt?: string }) => {
      onBeforePost?.();
      postCalls.push(input.prompt ?? '');
      return postResult;
    },
  },
});

mock.module('@/lib/comfyui/requeue', {
  namedExports: {
    requeueUpscaleFromGalleryEntry: async () => upscaleResult,
    requeueRefineFromGalleryEntry: async () => ({ ok: true, held: false }),
    requeueMoireCleanFromGalleryEntry: async () => ({ ok: true, held: false }),
  },
});

mock.module('@/lib/queue/vram-queue-guard', {
  namedExports: {
    guardQueueQualityForVram: async () => ({ runtime: undefined }),
  },
});

mock.module('@/lib/gallery/comfyui-gallery', {
  namedExports: {
    loadComfyGallery: () => [{ id: 'e1' }, { id: 'e2' }],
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

mock.module('@/lib/storage/shared-health-poll', {
  namedExports: {
    refreshSharedHealth: async () => ({
      comfyui: { ok: true, queuePending: 0, queueRunning: 0 },
    }),
  },
});

mock.module('@/lib/gallery/db-store', {
  namedExports: {
    awaitFullGalleryHydration: async () => undefined,
    galleryReadState: () => 'all',
    getGalleryEntryById: (id: string) =>
      id === 'e1' || id === 'e2' ? { id } : undefined,
  },
});

mock.module('@/lib/storage/browser-storage', {
  namedExports: {
    reloadBrowserStorageKeys: async () => true,
    flushBrowserStorageNow: async () => undefined,
  },
});

mock.module('@/lib/queue/held-max-queue', {
  namedExports: {
    HELD_MAX_JOBS_STORAGE_KEY: 'prompt-studio.held-max-jobs.v1',
    listHeldMaxJobs: () => [...stored],
    heldJobRegistration: () => ({ prompt: 'a portrait', tool: 'image' }),
    heldMaxFlushStatus: (flushed: number, dropped: number) =>
      `Flushed ${flushed}${dropped ? `, dropped ${dropped}` : ''}.`,
    notifyHeldMaxDropped: () => undefined,
    removeHeldMaxJob: (id: string) => {
      removed.push(id);
      stored = stored.filter(item => item.id !== id);
    },
    isRawHealthIdle: (data: Record<string, unknown> | null | undefined) => {
      const c = (data as { comfyui?: { ok?: boolean; queuePending?: number; queueRunning?: number } } | null)?.comfyui;
      return Boolean(c && c.ok === true && c.queuePending === 0 && c.queueRunning === 0);
    },
    mergeHeldMaxJobs: (a: typeof stored, b: typeof stored) => {
      const seen = new Set<string>();
      const out: typeof stored = [];
      for (const j of [...a, ...b]) {
        if (!j?.id || seen.has(j.id)) continue;
        seen.add(j.id);
        out.push(j);
      }
      return out;
    },
    replaceHeldMaxJobs: (jobs: typeof stored) => {
      restored.push(jobs);
      stored = [...jobs];
    },
    restoreClearedHeldMaxJobs: (jobs: typeof stored) => {
      restored.push(jobs);
      for (const job of jobs) {
        if (!stored.some(item => item.id === job.id)) stored.push(job);
      }
      return 'ok';
    },
  },
});

const genJob = (id: string, prompt = id) => ({
  id,
  kind: 'generate' as const,
  label: id,
  prompt,
  negativePrompt: '',
  model: 'flux',
  tool: 'image' as const,
  qualityProfile: 'max' as const,
  params: {},
  createdAt: 1,
});

function setLock(available: boolean) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: async (_name: string, _opts: unknown, cb: (lock: object | null) => Promise<unknown>) =>
          cb(available ? { name: 'castcut-held-best-flush' } : null),
      },
    },
  });
}

beforeEach(async () => {
  stored = [];
  removed.length = 0;
  restored.length = 0;
  toasts.length = 0;
  postCalls = [];
  onBeforePost = null;
  upscaleResult = { ok: true, held: false };
  postResult = {
    ok: true,
    promptId: 'p1',
    clientId: 'c1',
    comfyUrl: 'http://127.0.0.1:8188',
    releaseLiveSocket: () => undefined,
  };
  setLock(true);
  const mod = await import('./flush-held-best');
  mod.resetHeldBestFlushState();
});

describe('flushHeldBestJobs (#1130)', () => {
  it('two tabs with one stored list, B has old list: sends once only', async () => {
    const { flushHeldBestJobs } = await import('./flush-held-best');
    const oldList = [genJob('h1', 'first')];
    stored = [...oldList];

    // Tab A sends h1 (removing it from stored).
    const a = await flushHeldBestJobs(oldList as never, { auto: true });
    assert.equal(a.flushed, 1);
    assert.equal(stored.length, 0);

    // Tab B gets lock later with stale oldList — re-reads stored and sends nothing.
    const b = await flushHeldBestJobs(oldList as never, { auto: true });
    assert.equal(b.skipped, true);
    assert.deepEqual(postCalls, ['first']);
  });

  it('failing job over 10 auto health reads: sent once, toasted once; retries after 5 min; manual at once', async () => {
    const { flushHeldBestJobs, AUTO_FLUSH_RETRY_COOLDOWN_MS } = await import('./flush-held-best');
    stored = [genJob('h1', 'fail-me')];
    postResult = { ok: false, error: 'boom 500', releaseLiveSocket: () => undefined };
    let now = 1_000_000;

    for (let i = 0; i < 10; i += 1) {
      await flushHeldBestJobs(undefined, { auto: true, now: () => now + i * 1000 });
    }
    assert.equal(postCalls.length, 1);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0]?.tone, 'danger');
    assert.match(toasts[0]?.text ?? '', /boom 500/);

    // Manual Flush held Best retries immediately even inside cooldown.
    await flushHeldBestJobs(undefined, { auto: false, now: () => now + 20_000 });
    assert.equal(postCalls.length, 2);

    // After 5 minutes (from the manual retry at now + 20_000), automatic sending retries.
    now += 20_000 + AUTO_FLUSH_RETRY_COOLDOWN_MS + 1000;
    await flushHeldBestJobs(undefined, { auto: true, now: () => now });
    assert.equal(postCalls.length, 3);
  });

  it('without navigator.locks: removes before send, restores on failure, no auto loop', async () => {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    const { flushHeldBestJobs } = await import('./flush-held-best');
    stored = [genJob('h1', 'offline-job')];
    postResult = { ok: false, error: 'offline', releaseLiveSocket: () => undefined };

    await flushHeldBestJobs(undefined, { auto: true, now: () => 5000 });
    assert.equal(postCalls.length, 1);
    assert.deepEqual(removed, ['h1']);
    assert.equal(restored.length, 1);
    assert.equal(stored.length, 1);

    // Second auto call right after does NOT loop.
    await flushHeldBestJobs(undefined, { auto: true, now: () => 5100 });
    assert.equal(postCalls.length, 1);
  });

  it('result.held halfway: keeps remaining jobs, no error, no toast', async () => {
    const { flushHeldBestJobs } = await import('./flush-held-best');
    stored = [
      { id: 'u1', kind: 'upscale', label: 'U1', entryId: 'e1', qualityProfile: 'max', createdAt: 1 },
      { id: 'u2', kind: 'upscale', label: 'U2', entryId: 'e2', qualityProfile: 'max', createdAt: 2 },
    ];
    upscaleResult = { ok: true, held: true };

    const res = await flushHeldBestJobs(undefined, { auto: true });
    assert.equal(res.heldAgain, true);
    assert.equal(res.failed, 0);
    assert.equal(res.error, null);
    assert.equal(toasts.length, 0);
    assert.equal(stored.length, 2);
  });

  it('Clear held halfway: cleared job is not sent', async () => {
    const { flushHeldBestJobs } = await import('./flush-held-best');
    stored = [genJob('h1', 'first'), genJob('h2', 'second')];
    onBeforePost = () => {
      // Simulate user pressing Clear held while the first job is being sent.
      stored = stored.filter(item => item.id !== 'h2');
    };

    const res = await flushHeldBestJobs(undefined, { auto: true });
    assert.equal(res.flushed, 1);
    assert.deepEqual(postCalls, ['first']);
  });
});
