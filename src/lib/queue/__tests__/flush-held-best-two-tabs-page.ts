/**
 * One browser tab for flush-held-best-two-tabs.test.ts, in a worker thread.
 * It has its own real copy of browser-storage.ts (its own `cache`), held-max-queue.ts, and
 * flush-held-best.ts. IndexedDB (`appDb.kv`) and Web Locks (`navigator.locks`) are proxied to the
 * parent test thread so both tabs share one real store and one real lock queue.
 */
import { mock } from 'node:test';
import { parentPort } from 'node:worker_threads';

export type WorkerMsg =
  | { do: 'init' }
  | { do: 'list' }
  | { do: 'flush'; auto?: boolean }
  | { do: 'reply'; id: number; value: unknown };

const port = parentPort!;
let nextId = 1;
const pending = new Map<number, (value: unknown) => void>();

function rpc(kind: string, payload?: unknown): Promise<unknown> {
  const id = nextId++;
  return new Promise(resolve => {
    pending.set(id, resolve);
    port.postMessage({ rpc: kind, id, payload });
  });
}

// Install minimal browser globals + shared navigator.locks proxied to parent.
const storageMap = new Map<string, string>();
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    localStorage: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => storageMap.set(k, v),
      removeItem: (k: string) => storageMap.delete(k),
      clear: () => storageMap.clear(),
      key: (i: number) => [...storageMap.keys()][i] ?? null,
      get length() {
        return storageMap.size;
      },
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  },
});
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    locks: {
      request: async (
        name: string,
        optsOrCb: unknown,
        maybeCb?: (lock: object | null) => Promise<unknown>
      ) => {
        const cb = (typeof optsOrCb === 'function' ? optsOrCb : maybeCb) as (
          lock: object | null
        ) => Promise<unknown>;
        const acquired = (await rpc('lock-acquire', { name })) as boolean;
        if (!acquired) return cb(null);
        try {
          return await cb({ name });
        } finally {
          await rpc('lock-release', { name });
        }
      },
    },
  },
});

mock.module('@/lib/app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: async (key: string) => rpc('kv-get', { key }),
        put: async (row: { key: string; value: unknown }) => rpc('kv-put', row),
        delete: async (key: string) => rpc('kv-delete', { key }),
        toArray: async () => rpc('kv-all'),
      },
    },
  },
});

mock.module('@/lib/storage/auto-storage-sync', {
  namedExports: {
    scheduleAutoPushStorage: () => undefined,
    cancelScheduledAutoPush: () => undefined,
  },
});

mock.module('@/lib/app/toast', {
  namedExports: {
    pushAppToast: () => undefined,
  },
});

mock.module('@/lib/comfyui/queue-request', {
  namedExports: {
    postComfyUiPrompt: async (input: { prompt?: string }) => {
      await rpc('post', { prompt: input.prompt ?? '' });
      return {
        ok: true,
        promptId: `p-${Math.random().toString(36).slice(2, 6)}`,
        clientId: 'c1',
        comfyUrl: 'http://127.0.0.1:8188',
        releaseLiveSocket: () => undefined,
      };
    },
  },
});

mock.module('@/lib/queue/vram-queue-guard', {
  namedExports: {
    guardQueueQualityForVram: async () => ({ runtime: undefined }),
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
    getGalleryEntryById: () => undefined,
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

const modulesPromise = Promise.all([
  import('@/lib/storage/browser-storage'),
  import('@/lib/queue/held-max-queue'),
  import('@/lib/queue/flush-held-best'),
]);

port.on('message', async (msg: WorkerMsg) => {
  if (msg.do === 'reply') {
    const resolve = pending.get(msg.id);
    pending.delete(msg.id);
    resolve?.(msg.value);
    return;
  }
  const [storage, held, flush] = await modulesPromise;
  try {
    if (msg.do === 'init') {
      storage.resetBrowserStorageCache();
      await storage.initBrowserStorage();
      port.postMessage({ done: true });
    } else if (msg.do === 'list') {
      port.postMessage({ done: held.listHeldMaxJobs() });
    } else if (msg.do === 'flush') {
      const result = await flush.flushHeldBestJobs(undefined, { auto: msg.auto });
      port.postMessage({ done: result });
    }
  } catch (err) {
    port.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
});
