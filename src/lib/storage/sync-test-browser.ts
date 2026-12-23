/**
 * Test-only: a stand-in browser (window, localStorage, sessionStorage, document) and a stand-in
 * server for /api/health and /api/storage, for unit tests that run the real sync modules. Not
 * imported by the app.
 *
 * The server keeps each namespace's copy; PUT pulls it, POST replaces it (as the routes do for
 * settings and studio-extras) and is recorded in `posts`. A namespace in `cutOff` fails its pull
 * the way a page that left mid-pull does: the request never comes back to this page.
 *
 * With `merge`, a studio-extras push goes through the server's real merge instead (#644).
 */

import { mergeStudioExtrasPushWithEdits } from './record-list-sync';

function makeStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, String(value)),
    removeItem: (key: string) => void values.delete(key),
    clear: () => values.clear(),
  };
}

export type StoragePost = { namespace: string; data: unknown; castBases?: unknown };

export type SyncTestServer = {
  /** The server's copy of each namespace. */
  store: Map<string, unknown>;
  /** Every POST /api/storage, in order. */
  posts: StoragePost[];
  /** Namespaces whose pull fails (the page left, or the server is unreachable). */
  cutOff: Set<string>;
  /** Runs after a push is saved and before its answer: an edit meanwhile, or a throw (lost). */
  onSaved: { run: (() => void) | null };
  /** Fire a window event (pagehide) on the stand-in page. */
  dispatch: (type: string) => void;
  restore: () => void;
};

export function installSyncTestBrowser({ merge = false } = {}): SyncTestServer {
  const listeners = new Map<string, Array<(event: Event) => void>>();
  const realFetch = globalThis.fetch;
  // No other tabs (tab-sync.ts): Node's BroadcastChannel would keep the test process running.
  const realBroadcastChannel = globalThis.BroadcastChannel;
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined });
  const store = new Map<string, unknown>();
  const posts: StoragePost[] = [];
  const cutOff = new Set<string>();
  const onSaved: SyncTestServer['onSaved'] = { run: null };

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: makeStorage(),
      sessionStorage: makeStorage(),
      location: { pathname: '/play', search: '', href: 'http://test/play' },
      addEventListener(type: string, listener: (event: Event) => void) {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
      removeEventListener(type: string, listener: (event: Event) => void) {
        listeners.set(
          type,
          (listeners.get(type) ?? []).filter(other => other !== listener)
        );
      },
      dispatchEvent(event: Event) {
        for (const listener of listeners.get(event.type) ?? []) listener(event);
        return true;
      },
      setTimeout,
      clearTimeout,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      visibilityState: 'visible',
      documentElement: {
        dataset: {},
        style: {},
        classList: { add() {}, remove() {}, toggle() {} },
      },
      addEventListener() {},
      removeEventListener() {},
    },
  });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url.startsWith('/api/health')) return json({ storage: { enabled: true } });
    if (url.startsWith('/api/storage')) {
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body)) as StoragePost;
        posts.push(body);
        if (merge && body.namespace === 'studio-extras') {
          const { data, cast } = mergeStudioExtrasPushWithEdits(
            body.data as object,
            (store.get(body.namespace) ?? {}) as object,
            body.castBases
          );
          store.set(body.namespace, JSON.parse(JSON.stringify(data)));
          onSaved.run?.();
          return json({ ok: true, namespace: body.namespace, cast });
        }
        store.set(body.namespace, body.data);
        return json({ ok: true, namespace: body.namespace });
      }
      if (method === 'PUT') {
        const namespace = new URL(url, 'http://test').searchParams.get('namespace') ?? '';
        if (cutOff.has(namespace)) throw new TypeError('Failed to fetch');
        return json({ namespace, data: store.get(namespace) ?? null });
      }
    }
    return json({ ok: true });
  }) as typeof fetch;

  return {
    store,
    posts,
    cutOff,
    onSaved,
    dispatch: type => {
      for (const listener of listeners.get(type) ?? []) listener(new Event(type));
    },
    restore: () => {
      globalThis.fetch = realFetch;
      Object.defineProperty(globalThis, 'BroadcastChannel', {
        configurable: true,
        value: realBroadcastChannel,
      });
      delete (globalThis as { window?: unknown }).window;
      delete (globalThis as { document?: unknown }).document;
    },
  };
}

/** Let dynamic imports and the promises they start finish. */
export async function settleSync(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 20));
}
