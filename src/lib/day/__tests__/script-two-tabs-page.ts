/**
 * One browser tab for script-two-tabs.test.ts, in a worker thread: its own copy of the app's
 * script store and of what it has in memory, the app's own listener for other tabs, and the
 * runtime's real channel between them. The server is the test's.
 */
import { createElement } from 'react';
import { parentPort, workerData } from 'node:worker_threads';

type Client = typeof import('../scene-script-store-client');
type Scripts = typeof import('../scene-scripts');
/** What the test asks a tab to do. */
export type TabStep =
  | { do: 'open' | 'list' }
  | { do: 'rename' | 'text'; id: string; to: string }
  | { do: 'delete' | 'archive'; id: string }
  | { do: 'answer'; request: number; body: unknown };

const port = parentPort!;
const waiting = new Map<number, (body: unknown) => void>();
let requests = 0;
let client: Client;
let scripts: Scripts;

const noop = () => {};
const element = (nodeName: string) => ({
  nodeType: 1,
  nodeName,
  tagName: nodeName,
  namespaceURI: 'http://www.w3.org/1999/xhtml',
  style: {},
  addEventListener: noop,
  removeEventListener: noop,
  setAttribute: noop,
  appendChild: noop,
});
const kept = new Map<string, string>();
const view = Object.assign(new EventTarget(), {
  localStorage: {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    key: () => null,
    length: 0,
  },
  HTMLIFrameElement: class {},
});
const page = Object.assign(new EventTarget(), {
  nodeType: 9,
  nodeName: '#document',
  defaultView: view,
  activeElement: null,
  visibilityState: 'visible',
});
Object.assign(view, { window: view, document: page });
Object.assign(globalThis, {
  window: view,
  document: page,
  fetch: async (url: string, init?: RequestInit) => {
    const request = (requests += 1);
    const body = await new Promise(done => {
      waiting.set(request, done);
      port.postMessage({ request, url, method: init?.method ?? 'GET', body: init?.body });
    });
    return Response.json(body);
  },
});

async function open(): Promise<void> {
  // A database that answers, with nothing in it: here there is none, and every read failed.
  const { appDb } = await import('../../app/db');
  Object.assign(appDb!.kv, { get: async () => undefined });
  client = await import('../scene-script-store-client');
  scripts = await import('../scene-scripts');
  const { default: TabSyncInit } = await import('../../../components/TabSyncInit');
  const { createRoot } = await import('react-dom/client');
  const { flushSync } = await import('react-dom');
  const root = createRoot(Object.assign(element('DIV'), { ownerDocument: page }) as never);
  flushSync(() => root.render(createElement(TabSyncInit)));
  await client.syncSceneScriptsWithServer();
}

async function step(asked: TabStep): Promise<unknown> {
  if (asked.do === 'open') await open();
  else if (asked.do === 'archive') {
    const script = client.loadSceneScriptStore().scripts.find(entry => entry.id === asked.id)!;
    await client.archiveSceneScript(script);
  } else if (asked.do === 'delete') {
    const cache = { scripts: client.loadSceneScriptStore().scripts };
    client.applySceneScriptsPatch(scripts.removeScriptPatch(cache, asked.id));
  } else if (asked.do === 'rename') {
    const cache = { scripts: client.loadSceneScriptStore().scripts };
    client.applySceneScriptsPatch(scripts.renameScriptPatch(cache, asked.id, asked.to)!);
  } else if (asked.do === 'text') {
    client.applySceneScriptsPatch({
      scripts: client
        .loadSceneScriptStore()
        .scripts.map(entry =>
          entry.id === asked.id
            ? { ...entry, source: asked.to, updatedAt: scripts.scriptChangedAt(entry) }
            : entry
        ),
    });
  }
  return client
    .loadSceneScriptStore()
    .scripts.map(({ id, name, source }) => ({ id, name, source }));
}

if (workerData?.castcutTab) {
  port.on('message', (asked: TabStep) => {
    if (asked.do === 'answer') {
      waiting.get(asked.request)?.(asked.body);
      waiting.delete(asked.request);
      return;
    }
    void step(asked).then(
      done => port.postMessage({ done }),
      error => port.postMessage({ failed: String(error?.stack ?? error) })
    );
  });
}
