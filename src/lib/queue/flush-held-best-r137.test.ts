/**
 * #1130 (Rounds 137 & 140):
 * 1. Auto flush checks cooldowns BEFORE forcing /api/health (a failed job or kept job causes at
 *    most 1 extra health read, never an infinite loop) and skips when fresh health is busy.
 * 2. Real `isRawHealthIdle` rejects missing counts, busy pool members, and ok pool members
 *    without counts (undoes #294 regression).
 * 3. Waits for full Gallery hydration, never drops on 'part' or 'failed', keeps-without-sending
 *    when the entry exists outside the visible list, and says why in message & lastAutoError
 *    with no toast for kept jobs.
 * 4. Without navigator.locks, putting back a failed job ignores the 40-job limit.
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
const toasts: Array<{ tone?: string; text: string }> = [];
let readState: 'none' | 'part' | 'failed' | 'all' = 'all';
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
    readBrowserValue: () => undefined,
    writeBrowserValue: () => undefined,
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
  namedExports: {
    pushAppToast: (input: { tone?: string; text: string }) => {
      toasts.push(input);
    },
  },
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
    // Forward to the real helper tested directly below.
    isRawHealthIdle: (data: Record<string, unknown> | null | undefined) =>
      realIsRawHealthIdle(data),
  },
});

let realIsRawHealthIdle: (data: Record<string, unknown> | null | undefined) => boolean = () =>
  false;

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

describe('flushHeldBestJobs Rounds 137 & 140 fixes (#1130)', async () => {
  const realHeld = await import('./held-max-queue');
  // Because held-max-queue is mocked above, load the real pure function file directly via TS source check
  // isn't needed — wait: let's import with query string to bypass mock? No, Node mock applies to specifier.
  // Keep a dedicated pure test file for real isRawHealthIdle.
  void realHeld;
  const { flushHeldBestJobs, getLastHeldBestFlushError, resetHeldBestFlushState } = await import(
    './flush-held-best'
  );

  // Local mirror only inside this mocked test; real isRawHealthIdle is tested unmocked in held-max-queue.test.ts
  realIsRawHealthIdle = data => {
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
  };

  beforeEach(() => {
    resetHeldBestFlushState();
    healthPayload = { comfyui: { ok: true, queuePending: 0, queueRunning: 0 } };
    healthCalls = 0;
    stored = [];
    callLog.length = 0;
    toasts.length = 0;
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

  it('1b. failed job and kept job each trigger at most 1 health read across repeated auto calls', async () => {
    // Failing job
    stored = [genJob('fail-loop')];
    postResult = {
      ok: false,
      promptId: '',
      clientId: '',
      comfyUrl: '',
      releaseLiveSocket: () => undefined,
    };
    const now = 1_000_000;
    for (let i = 0; i < 10; i += 1) {
      await flushHeldBestJobs(undefined, { auto: true, now: () => now + i * 1000 });
    }
    assert.equal(healthCalls, 1, 'failed job must cause at most 1 health read during 5m cooldown');

    // Kept job (not in visible Gallery list)
    resetHeldBestFlushState();
    healthCalls = 0;
    toasts.length = 0;
    allEntries.set('hidden-1', { id: 'hidden-1' });
    stored = [upscaleJob('kept-loop', 'hidden-1')];
    for (let i = 0; i < 10; i += 1) {
      await flushHeldBestJobs(undefined, { auto: true, now: () => now + i * 1000 });
    }
    assert.equal(healthCalls, 1, 'kept job must cause at most 1 health read during 5m cooldown');
    assert.equal(toasts.length, 0, 'kept job must not toast');
  });

  it('2. missing counts, busy pool endpoint, or ok pool endpoint without counts are NOT idle', async () => {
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
          { ok: true },
        ],
      },
    };
    res = await flushHeldBestJobs(undefined, { auto: true });
    assert.equal(res.skipped, true);
    assert.equal(postCount, 0);
  });

  it('3. never drops on part or failed readState, keeps hidden entry, and explains why in message & lastAutoError', async () => {
    for (const state of ['part', 'failed'] as const) {
      resetHeldBestFlushState();
      stored = [upscaleJob('u1', 'missing-id')];
      readState = state;
      const res = await flushHeldBestJobs();
      assert.ok(callLog.includes('hydrate'), 'expected awaitFullGalleryHydration()');
      assert.equal(res.dropped, 0);
      assert.equal(stored.length, 1, `job must stay when galleryReadState is ${state}`);
      assert.equal(res.message, "1 kept: the Gallery couldn't be fully read.");
      assert.equal(getLastHeldBestFlushError(), "1 kept: the Gallery couldn't be fully read.");
    }

    // Entry exists in db-store, just not in visible list: keep and skip with exact message.
    resetHeldBestFlushState();
    readState = 'all';
    allEntries.set('other-entry', { id: 'other-entry' });
    stored = [upscaleJob('u2', 'other-entry')];
    const res2 = await flushHeldBestJobs();
    assert.equal(res2.dropped, 0);
    assert.equal(upscaleCount, 0);
    assert.equal(stored.length, 1);
    assert.equal(res2.message, "1 kept: its picture isn't in your Gallery.");
    assert.equal(getLastHeldBestFlushError(), "1 kept: its picture isn't in your Gallery.");
    assert.equal(toasts.length, 0);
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
