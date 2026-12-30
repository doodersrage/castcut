/**
 * The page couldn't read its whole Gallery and sends what it has: the server keeps every row it
 * holds. The page's store and push, and the server's own route and database. Made-up rows.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, it, mock } from 'node:test';
import * as pushFlush from '../settings/push-flush';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-short-push-'));
process.env.PROMPT_DATA_DIR = dir;
process.env.PROMPT_AUTH_ENABLED = 'false';
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const row = (id: string, queuedAt: number) =>
  ({ id, promptId: id, prompt: id, status: 'completed', queuedAt }) as ComfyGalleryEntry;
const table = new Map(Array.from({ length: 200 }, (_, i) => [`p${i}`, row(`p${i}`, i)]));
const newest = () => [...table.values()].sort((a, b) => b.queuedAt - a.queuedAt);
const query = (limit = Infinity) => ({
  toArray: async () => {
    if (limit === Infinity) throw new Error('the table did not answer');
    return newest().slice(0, limit);
  },
  first: async () => newest()[0],
  limit: (count: number) => query(count),
});
mock.module('../app/db', {
  namedExports: {
    appDb: {
      kv: { get: async () => undefined, put: async () => {}, delete: async () => {}, toArray: async () => [] },
      galleryEntries: {
        orderBy: () => ({ reverse: () => query() }),
        bulkPut: async (rows: ComfyGalleryEntry[]) => rows.forEach(one => table.set(one.id, one)),
        bulkDelete: async (ids: string[]) => ids.forEach(id => table.delete(id)),
      },
      transaction: async (_mode: string, _table: unknown, run: () => Promise<void>) => run(),
    },
  },
});
mock.module('../settings/push-flush', {
  namedExports: {
    ...pushFlush,
    isSettingsSyncedWithServer: () => true,
    pushAfterServerPull: () => undefined,
  },
});
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: Object.assign(new EventTarget(), {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 },
    requestIdleCallback: () => 0,
    setTimeout: () => 0,
    clearTimeout: () => undefined,
  }),
});

it('the read of the whole table fails, one job completes and the page saves: no row is lost', async () => {
  const server = await import('../sqlite/gallery');
  const route = await import('../../app/api/storage/route');
  const store = await import('./db-store');
  const { pushGallerySnapshotToServer } = await import('./server-sync');
  server.upsertGalleryEntries('', newest());
  const rows = () => (server.readGalleryEntries('') as ComfyGalleryEntry[]).map(one => one.id);
  assert.equal(rows().length, 200);
  let sent = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === '/api/health') return Response.json({ storage: { enabled: true } });
    assert.equal(String(input), '/api/storage');
    sent = (JSON.parse(String(init?.body)) as { data: unknown[] }).data.length;
    return route.POST(new Request('http://castcut.test/api/storage', init));
  }) as typeof fetch;
  await store.hydrateGalleryStore();
  store.setGalleryCache([row('new', 999), ...store.getGalleryCache()]);
  await pushGallerySnapshotToServer();
  assert.notEqual(store.galleryReadState(), 'all');
  assert.equal(sent, 49);
  assert.equal(rows().length, 201);
  assert.ok(rows().includes('p0') && rows().includes('new'));
});
