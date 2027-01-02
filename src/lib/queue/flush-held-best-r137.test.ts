/**
 * #1130 (Round 137): Covers all 6 reviewer requirements:
 * 1. Automatic flush re-reads /api/health inside the lock (stale idle reading never sends onto busy ComfyUI).
 * 2. Missing queue counts or busy pool endpoint are NOT idle (undoes #294 regression).
 * 3. Held upscale/refine/moire jobs wait for full Gallery hydration, never drop when galleryReadState !== 'all',
 *    and keep-without-sending when the entry exists outside the visible list.
 * 4. Without navigator.locks, putting back a failed job ignores the 40-job limit (replaceHeldMaxJobs).
 * 5. Reloads the held-max storage key again right before removeHeldMaxJob after a send.
 * 6. Manual flush pressed while already sending says "Already sending held Best jobs."
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

let healthPayload: Record<string, unknown> = {
  comfyui: { ok: true, queuePending: 0, queueRunning: 0 },
};
let healthCalls = 0;

let stored: Array<{
  id: string;
  createdAt: number;
  kind: 'generate' | 'upscale';
  qualityProfile: 'max';
  label: string;
  prompt?: string;
  model?: string;
  entryId?: string;
}> = [];
const callLog: string[] = [];
let readState: 'none' | 'recent' | 'all' = 'all';
let visibleEntries: Array<{ id: string }> = [];
let allEntries = new Map<string, { id: string }>();
let postHold: Promise<void> | null = null;
let releasePost: (() => void) | null = null;
let postResult = {
  ok: true,
  promptId: 'p-1',
  clientId: 'c-1',
  comfyUrl: 'http://127.0.0.1:8188',
  releaseLiveSocket: () => undefined,
};
let postCount = 0;
let upscaleCount = 0;

globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes('/api/health')) {
    healthCalls += 1;
    return Response.json(healthPayload);
  }
  return Response.json({});
}) as typeof fetch;

mock.module('@/lib/storage/browser-storage', {
  namedExports: {
    reloadBrowserStorageKeys: async () => {
      callLog.push('reload');
      return true;
    },
    flushBrowserStorageNow: async () => {
      callLog.push('flush');
    },
  },
});

mock.module('@/lib/gallery/db-store', {
  namedExports: {
    awaitFullGalleryHydration: async () => {
      callLog.push('hydrate');
    },
    galleryReadState: () => readState,
    getGalleryEntryById: (id: string) => allEntries.get(id),
  },
});

mock.module('@/lib/gallery/comfyui-gallery', {
  namedExports: {
    loadComfyGallery: () => visibleEntries,
  },
});

mock.module('@/lib/gallery/comfyui-gallery-client', {
  namedExports: { registerComfyGalleryJob: () => undefined },
});

mock.module('@/lib/gallery/comfyui-gallery-poller', {
  namedExports: { scheduleComfyGalleryPoll: async () => undefined },
});

mock.module('@/lib/comfyui/queue-request', {
  namedExports: {
    postComfyUiPrompt: async () => {
      postCount += 1;
      callLog.push('post');
      if (postHold) await postHold;
      return postResult;
    },
  },
});

mock.module('@/lib/comfyui/requeue', {
  namedExports: {
    requeueUpscaleFromGalleryEntry: async () => {
      upscaleCount += 1;
      return { ok: true, held: false };
    },
    requeueRefineFromGalleryEntry: async () => ({ ok: true, held: false }),
    requeueMoireCleanFromGalleryEntry: async () => ({ ok: true, held: false }),
  },
});

mock.module('@/lib/queue/vram-queue-guard', {
  namedExports: { guardQueueQualityForVram: async () => ({ runtime: undefined }) },
});

mock.module('@/lib/app/toast', {
  namedExports: { pushAppToast: () => undefined },
});

mock.module('@/lib/queue/held-max-queue', {
  namedExports: {
    HELD_MAX_JOBS_STORAGE_KEY: 'prompt-studio.held-max-jobs.v1',
    HELD_MAX_JOBS_LIMIT: 40,
    listHeldMaxJobs: () => [...stored],
    heldJobRegistration: () => ({ prompt: 'p', tool: 'image' }),
    heldMaxFlushStatus: (flushed: number, dropped: number) =>
      `Flushed ${flushed}${dropped ? `, dropped ${dropped}` : ''}.`,
    notifyHeldMaxDropped: () => undefined,
    removeHeldMaxJob: (id: string) => {
      callLog.push(`remove:${id}`);
      stored = stored.filter(j => j.id !== id);
    },
    replaceHeldMaxJobs: (jobs: typeof stored) => {
      callLog.push(`replace:${jobs.length}`);
      stored = [...jobs];
    },
    restoreClearedHeldMaxJobs: () => {
      // Simulate Clear-held Undo refusing at 40 jobs.
      if (stored.length >= 40) return 'full';
      return 'restored';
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
    isRawHealthIdle: (data: Record<string, unknown> | null | undefined) => {
      const typed = data as {
        comfyui?: { ok?: boolean; queuePending?: number; queueRunning?: number };
        comfyuiPool?: {
          enabled?: boolean;
          endpoints?: Array<{ ok?: boolean; queuePending?: number; queueRunning?: number }>;
        };
      } | null;
      const c = typed?.comfyui;
      if (!c || c.ok !== true || c.queuePending !== 0 || c.queueRunning !== 0) return false;
      const pool = typed?.comfyuiPool;
      if (pool?.enabled && pool.endpoints?.length) {
        let anyOk = false;
        for (const ep of pool.endpoints) {
          if (ep.ok !== true) continue;
          anyOk = true;
          if (ep.queuePending !== 0 || ep.queueRunning !== 0) return false;
        }
        if (!anyOk) return false;
      }
      return true;
    },
  },
});



const genJob = (id: string) => ({
  id,
  createdAt: 1,
  kind: 'generate' as const,
  qualityProfile: 'max' as const,
  label: id,
  prompt: `prompt-${id}`,
  model: 'flux',
});

const upscaleJob = (id: string, entryId: string) => ({
  id,
  createdAt: 1,
  kind: 'upscale' as const,
  qualityProfile: 'max' as const,
  label: id,
  entryId,
});

describe('flushHeldBestJobs Round 137 fixes (#1130)', async () => {
  const { flushHeldBestJobs, resetHeldBestFlushState } = await import('./flush-held-best');
  beforeEach(() => {
    resetHeldBestFlushState();
    healthPayload = { comfyui: { ok: true, queuePending: 0, queueRunning: 0 } };
    healthCalls = 0;
    stored = [];
    callLog.length = 0;
    readState = 'all';
    visibleEntries = [];
    allEntries = new Map();
    postHold = null;
    releasePost = null;
    postResult = {
      ok: true,
      promptId: 'p-1',
      clientId: 'c-1',
      comfyUrl: 'http://127.0.0.1:8188',
      releaseLiveSocket: () => undefined,
    };
    postCount = 0;
    upscaleCount = 0;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        locks: {
          request: async (_name: string, _opts: unknown, cb: (lock: object) => unknown) =>
            cb({ name: _name }),
        },
      },
    });
  });

  it('1. auto flush forces fresh /api/health inside lock and skips when server is busy', async () => {
    stored = [genJob('j1')];
    healthPayload = { comfyui: { ok: true, queuePending: 0, queueRunning: 1 } };
    const res = await flushHeldBestJobs(undefined, { auto: true });
    assert.ok(healthCalls >= 1, 'expected refreshSharedHealth to fetch /api/health');
    assert.equal(res.skipped, true);
    assert.equal(postCount, 0);
  });

  it('2. missing counts or busy pool endpoint are NOT idle', async () => {
    stored = [genJob('j1')];
    healthPayload = { comfyui: { ok: true } };
    let res = await flushHeldBestJobs(undefined, { auto: true });
    assert.equal(res.skipped, true);
    assert.equal(postCount, 0);

    healthPayload = {
      comfyui: { ok: true, queuePending: 0, queueRunning: 0 },
      comfyuiPool: {
        enabled: true,
        endpoints: [
          { ok: true, queuePending: 0, queueRunning: 0 },
          { ok: true, queuePending: 1, queueRunning: 0 },
        ],
      },
    };
    res = await flushHeldBestJobs(undefined, { auto: true });
    assert.equal(res.skipped, true);
    assert.equal(postCount, 0);
  });

  it('3. waits for full Gallery hydration, never drops when unread, and keeps hidden/other entry', async () => {
    stored = [upscaleJob('u1', 'missing-id')];
    readState = 'recent';
    const statuses: string[] = [];
    const res = await flushHeldBestJobs(undefined, {
      onStatus: msg => {
        if (msg) statuses.push(msg);
      },
    });
    assert.ok(callLog.includes('hydrate'), 'expected awaitFullGalleryHydration()');
    assert.equal(res.dropped, 0);
    assert.equal(stored.length, 1, 'job must stay when Gallery is not fully read');
    assert.ok(statuses.some(s => /loading/i.test(s)));

    // Entry exists in db-store, just not in visible list: keep and skip (do not send or drop).
    readState = 'all';
    allEntries.set('other-person-entry', { id: 'other-person-entry' });
    stored = [upscaleJob('u2', 'other-person-entry')];
    const res2 = await flushHeldBestJobs();
    assert.equal(res2.dropped, 0);
    assert.equal(upscaleCount, 0);
    assert.equal(stored.length, 1);
  });

  it('4. without navigator.locks, failed job is put back even when 40 other jobs are held', async () => {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    stored = [genJob('fail-1'), ...Array.from({ length: 40 }, (_, i) => genJob(`other-${i}`))];
    postResult = {
      ok: false,
      promptId: '',
      clientId: '',
      comfyUrl: '',
      releaseLiveSocket: () => undefined,
    };
    await flushHeldBestJobs();
    assert.equal(stored.length, 41, 'put-back must ignore the 40-job limit');
    assert.ok(stored.some(j => j.id === 'fail-1'));
  });

  it('5. reloads the held-max key again right before removeHeldMaxJob after a send', async () => {
    stored = [genJob('j1')];
    await flushHeldBestJobs();
    const postIdx = callLog.indexOf('post');
    const removeIdx = callLog.indexOf('remove:j1');
    assert.ok(postIdx >= 0 && removeIdx > postIdx);
    const reloadedBetween = callLog.slice(postIdx + 1, removeIdx).includes('reload');
    assert.equal(reloadedBetween, true, 'expected reload between post and removeHeldMaxJob');
  });

  it('6. manual flush while already sending says "Already sending held Best jobs."', async () => {
    stored = [genJob('j1')];
    postHold = new Promise<void>(resolve => {
      releasePost = resolve;
    });
    const first = flushHeldBestJobs();
    await new Promise(resolve => setTimeout(resolve, 10));
    const statuses: string[] = [];
    const second = await flushHeldBestJobs(undefined, {
      onStatus: msg => {
        if (msg) statuses.push(msg);
      },
    });
    assert.equal(second.skipped, true);
    assert.equal(second.message, 'Already sending held Best jobs.');
    assert.ok(statuses.includes('Already sending held Best jobs.'));
    releasePost?.();
    await first;
  });
});
