/**
 * Every cut is kept under an entry of its own: a cut made twice, and a Re-cut of a film, never name
 * the entry of a film that is there, so none of them replaces its kept copy. Whoever keeps it: the
 * server as its encode ends, the server when the page asks, or the page by sending the file. The
 * encode is a stand-in.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { installSyncTestBrowser, type SyncTestServer } from '../storage/sync-test-browser';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('../video/blob-download', {
  namedExports: { downloadFilmBlob: () => {}, shareFilmBlob: async () => false },
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const EXISTING = '0f8fad5b-d9cb-469f-a165-70867728950e';
type Keeper = 'the server, as its encode ends' | 'the server, asked by the page' | 'the page';

let browser: SyncTestServer;
let keeper: Keeper;
/** Every entry a copy was kept under, in order. */
let keptUnder: string[] = [];
let queued: Array<Record<string, unknown>> = [];

before(() => {
  browser = installSyncTestBrowser();
  // The page's timers, for the wait between two looks at the encode.
  Object.assign(globalThis.window, {
    setTimeout: (run: () => void) => globalThis.setTimeout(run, 0),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  });
  const others = globalThis.fetch;
  let asked: string | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const posts = init?.method === 'POST';
    if (url === '/api/film/assemble' && !posts) return Response.json({ available: true });
    if (url === '/api/film/assemble') {
      asked = JSON.parse(String(init!.body)).keepAs?.entryId;
      return Response.json({ job: { id: 'job-1' } });
    }
    if (url.includes('download=1'))
      return new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' }));
    if (url.startsWith('/api/film/assemble?')) {
      const kept = keeper === 'the server, as its encode ends' && asked;
      if (kept) keptUnder.push(kept);
      return Response.json({
        job: {
          ...{ status: 'completed', ratio: 1, extension: 'mp4' },
          ...(kept ? { kept: { entryId: kept, originalPath: `kept/${kept}` } } : {}),
        },
      });
    }
    if (url === '/api/cut/renders' && posts) {
      queued.push(JSON.parse(String(init!.body)));
      return Response.json({ render: { id: 'render-1' } });
    }
    if (url === '/api/gallery/media/persist') {
      const form = init!.body instanceof FormData ? init!.body : null;
      if (!form && keeper === 'the page') return Response.json({ error: 'gone' }, { status: 404 });
      const id = String(form?.get('galleryEntryId') ?? JSON.parse(String(init!.body)).galleryEntryId);
      keptUnder.push(id);
      return Response.json({ url: `/kept/${id}`, originalUrl: `/kept/${id}`, originalPath: id });
    }
    return others(input as string, init);
  }) as typeof fetch;
});
after(() => browser.restore());
beforeEach(() => {
  keptUnder = [];
  queued = [];
});

const shots = [{ title: 'One', kind: 'clip' as const, url: '/api/comfyui/view?filename=one.mp4', seconds: 2 }];
const cut = { shots, characterId: 'cast-1', characterName: 'Rosa', source: 'day' as const };

for (const who of [
  'the server, as its encode ends',
  'the server, asked by the page',
  'the page',
] as const)
  describe(`a film kept by ${who}`, () => {
    it('a new cut, the same cut again and a Re-cut each get an entry of their own', async () => {
      keeper = who;
      const { assembleAndStampFilm } = await import('./character-film-assemble');
      const { recutFilm } = await import('./recut');
      const entry = {
        ...{ id: EXISTING, characterId: 'cast-1', derivedKind: 'film' },
        cutRecipe: { version: 1, source: 'day', shots },
      } as unknown as ComfyGalleryEntry;
      const again = { entry, characterName: 'Rosa', shape: 'wide', quality: '720p' } as const;
      const first = await assembleAndStampFilm(cut);
      const films = [
        first,
        await assembleAndStampFilm({ ...cut, parentGalleryEntryId: EXISTING }),
        await recutFilm(again),
        await recutFilm(again),
      ];
      assert.deepEqual(films.map(film => film.persisted), [true, true, true, true]);
      assert.deepEqual(keptUnder, films.map(film => film.entryId));
      // Each says how it was cut, for who keeps it later.
      assert.deepEqual(first.cutRecipe?.shots.map(shot => shot.url), [shots[0]!.url]);
      assert.equal(new Set([EXISTING, ...keptUnder]).size, 5);
      assert.equal(keptUnder.every(id => UUID.test(id)), true);
    });
  });

it('a cut lined up for the server to render names no entry to keep it under', async () => {
  const { queueCutFilmRender } = await import('./character-film-assemble');
  await queueCutFilmRender({ ...cut, parentGalleryEntryId: EXISTING, label: 'Rosa' });
  assert.equal(queued.length, 1);
  assert.equal(JSON.stringify(queued[0]).includes('keepAs'), false);
  assert.deepEqual(keptUnder, []);
});
