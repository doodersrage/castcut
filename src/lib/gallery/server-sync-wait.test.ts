/**
 * The first merge with the server waits for the browser's saved work (#697): that says what is in
 * use when the merge passes the size limit. The stand-in database answers when told to.
 */
import assert from 'node:assert/strict';
import { it, mock } from 'node:test';

let answerReads = () => {};
const answering = new Promise<void>(resolve => (answerReads = resolve));
const query = () => ({ toArray: async () => [], first: async () => undefined, limit: () => query() });
mock.module('../app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: () => answering,
        toArray: () => answering.then(() => []),
        put: async () => {},
        delete: async () => {},
      },
      galleryEntries: {
        orderBy: () => ({ reverse: query }),
        bulkPut: async () => {},
        bulkDelete: async () => {},
      },
      transaction: async (_mode: string, _table: unknown, run: () => Promise<void>) => run(),
    },
  },
});
mock.module('../storage/auto-storage-sync', {
  namedExports: { scheduleAutoPushStorage: () => undefined },
});
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: Object.assign(new EventTarget(), {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 },
    requestIdleCallback: (run: () => void) => setTimeout(run, 0),
    setTimeout,
    clearTimeout,
  }),
});
const asked: string[] = [];
globalThis.fetch = (async (url: string | URL | Request) => {
  asked.push(url instanceof Request ? url.url : String(url));
  return asked.at(-1)!.startsWith('/api/health')
    ? Response.json({ storage: { enabled: true } })
    : Response.json({ data: null });
}) as typeof fetch;
const storageRequests = () => asked.filter(url => url.startsWith('/api/storage'));

it('asks the server for its Gallery only once the saved work has loaded', async () => {
  const { pullAndMergeGalleryFromServer } = await import('./server-sync');
  const { hydrateGalleryStore } = await import('./db-store');
  await hydrateGalleryStore();
  const pulling = pullAndMergeGalleryFromServer();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.ok(asked.some(url => url.startsWith('/api/health')));
  assert.deepEqual(storageRequests(), []);

  answerReads();
  assert.equal((await pulling).ok, true);
  assert.ok(storageRequests().some(url => url.includes('comfy-gallery')));
});
