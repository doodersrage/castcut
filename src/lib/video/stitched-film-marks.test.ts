/**
 * A film stitched from Gallery clips (Gallery Stitch, a Day series) is kept with a cut recipe of
 * every clip: it carries the strictest adult mark across all of them and follows any of them
 * held later — on the page (adult-check.ts, its sources) and on the server (adultFilmLink) — not
 * only the mark of its first clip, the parent it names. The stitch runs end to end here: the
 * server encode is a stand-in fetch, and the Gallery a list.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import type { GalleryAdultCheckState } from '../gallery/adult-check';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

// The stitch is page code: what it leaves running after it returns (a saved-state write) reads
// the page's storage. An in-memory one, so it never fails after a test has ended.
if (!(globalThis as { localStorage?: unknown }).localStorage) {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

let gallery: ComfyGalleryEntry[] = [];
const added: ComfyGalleryEntry[] = [];

mock.module('../gallery/comfyui-gallery', {
  namedExports: {
    loadComfyGallery: () => gallery,
    // What the stitch reads of an entry (video-stitch.ts): its first file, a video.
    galleryEntryPrimaryViewUrl: (entry: ComfyGalleryEntry) =>
      `/api/comfyui/view?filename=${entry.images[0]?.filename}&subfolder=&type=output`,
    galleryEntryPrimaryMediaKind: () => 'video',
    addComfyGalleryEntry: (input: ComfyGalleryEntry) => {
      added.push(input);
      return input;
    },
  },
});
mock.module('../gallery/media-client', {
  namedExports: {
    durableGalleryOriginalUrl: (id: string) => `/api/gallery/media/${id}?variant=original`,
    persistGalleryOriginal: async (id: string) => ({
      originalPath: `gallery-media/_global/${id}/original.mp4`,
      originalUrl: `/api/gallery/media/${id}?variant=original`,
    }),
    persistGalleryOriginalFromFilmJob: async (id: string) => ({
      originalPath: `gallery-media/_global/${id}/original.mp4`,
      originalUrl: `/api/gallery/media/${id}?variant=original`,
    }),
  },
});
mock.module('./blob-download', {
  namedExports: { downloadFilmBlob: () => {}, shareFilmBlob: async () => false },
});
mock.module('../app/server-notices-client', {
  namedExports: { markServerNoticeSaid: () => {} },
});
const recutCalls: Array<Record<string, unknown>> = [];
mock.module('../film/character-film-assemble-lazy', {
  namedExports: {
    assembleAndStampFilm: async (input: Record<string, unknown>) => {
      recutCalls.push(input);
      return { blob: new Blob([]), filename: 'recut.mp4', persisted: true, entryId: 'recut-1' };
    },
    downloadFilmBlob: () => {},
  },
});
mock.module('../comfyui/settings', {
  namedExports: { loadComfyUiSettings: () => ({ apiUrl: 'http://127.0.0.1:1' }) },
});

let stitch: typeof import('./assemble').stitchSelectedGalleryVideos;
let adult: typeof import('../gallery/adult-check');
let newEntryAdultMark: typeof import('../gallery/picture-check').newEntryAdultMark;
let setPictureCheckOff: typeof import('../gallery/picture-check').setPictureCheckOff;
const realFetch = globalThis.fetch;
const hadWindow = 'window' in globalThis;

before(async () => {
  // The server encode, stood in: available, one job, done at once, an MP4 to download.
  (globalThis as { window?: unknown }).window = globalThis;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/film/assemble' && (!init?.method || init.method === 'GET')) {
      return Response.json({ available: true });
    }
    if (url === '/api/film/assemble') return Response.json({ job: { id: 'job-1' } });
    if (url.includes('download=1')) {
      return new Response(new Blob([new Uint8Array([0, 0, 0, 24, 1, 2, 3])], { type: 'video/mp4' }));
    }
    return Response.json({ job: { status: 'completed', ratio: 1, extension: 'mp4' } });
  }) as typeof fetch;
  ({ stitchSelectedGalleryVideos: stitch } = await import('./assemble'));
  adult = await import('../gallery/adult-check');
  ({ newEntryAdultMark, setPictureCheckOff } = await import('../gallery/picture-check'));
  setPictureCheckOff(false);
});
after(() => {
  globalThis.fetch = realFetch;
  if (!hadWindow) delete (globalThis as { window?: unknown }).window;
});

function clip(id: string, at: number, state?: GalleryAdultCheckState): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    prompt: `clip ${id}`,
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: at,
    completedAt: at,
    images: [{ filename: `${id}.mp4`, subfolder: '', type: 'output', format: 'video/mp4' }],
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
  } as ComfyGalleryEntry;
}

/** Stitch the passed clips; the film as addComfyGalleryEntry would store it (its mark too). */
async function stitched(clips: ComfyGalleryEntry[], all: ComfyGalleryEntry[] = clips) {
  gallery = all;
  added.length = 0;
  await stitch({ entries: clips, title: 'Walk' });
  assert.equal(added.length, 1, 'one film kept');
  const input = added[0]!;
  const adultCheck = newEntryAdultMark(input, all, 5);
  return { ...input, ...(adultCheck ? { adultCheck } : {}) } as ComfyGalleryEntry;
}

describe('a stitched film carries every clip’s mark', () => {
  it('its cut recipe names every clip', async () => {
    const clips = [clip('a', 1, 'passed'), clip('b', 2, 'passed'), clip('c', 3, 'passed')];
    const film = await stitched(clips);
    assert.deepEqual(
      film.cutRecipe?.shots.map(shot => shot.entryId),
      ['a', 'b', 'c']
    );
  });

  it('a later clip held (withheld, pending) holds the film — not only the first clip’s mark', async () => {
    const first = clip('a', 1, 'passed');
    for (const state of ['withheld', 'pending'] as const) {
      const later = clip('b', 2, 'passed');
      const film = await stitched([first, later]);
      // The later clip is held after the film was cut (its re-check failed, a gate pending).
      const now = [first, { ...later, adultCheck: { state, at: 9 } }, film];
      const lookup = adult.adultParentLookup(now);
      assert.equal(adult.adultEntryMayLeave(film, lookup), false, state);
      assert.equal(adult.isGalleryEntryHiddenIn(film, lookup), true, state);
    }
  });

  it('a clip held up its chain at stitch time is refused before the encode (unchanged)', async () => {
    const still = {
      ...clip('s', 0, 'withheld'),
      images: [{ filename: 's.png', subfolder: '', type: 'output' }],
    } as ComfyGalleryEntry;
    // Made before marks were inherited: no mark of its own, so the stitch picker offers it.
    const legacy = { ...clip('b', 2), parentGalleryEntryId: 's', derivedKind: 'i2v' } as ComfyGalleryEntry;
    gallery = [still, clip('a', 1, 'passed'), legacy];
    added.length = 0;
    await assert.rejects(stitch({ entries: gallery.slice(1) }), /can't leave the app/);
    assert.equal(added.length, 0);
  });

  it('all clips passed it may leave; one withheld later and it may not (looked up through its shots)', async () => {
    const first = clip('a', 1, 'passed');
    const later = clip('b', 2, 'passed');
    const film = await stitched([first, later]);
    const lookup = adult.adultParentLookup([first, later, film]);
    assert.equal(adult.adultEntryMayLeave(film, lookup), true, 'all passed: it may leave');
    const withheld = { ...later, adultCheck: { state: 'withheld' as const, at: 9 } };
    assert.equal(
      adult.adultEntryMayLeave(film, adult.adultParentLookup([first, withheld, film])),
      false
    );
  });
});

describe('a stitch with a clip that has no mark is read on its own frames', () => {
  it('held for its own picture read until the reader looks at it', async () => {
    const film = await stitched([clip('a', 1, 'passed'), clip('b', 2)]);
    assert.ok(adult.isGalleryEntryAwaitingPictureCheck(film), JSON.stringify(film.adultCheck));
    assert.equal(adult.adultEntryMayLeave(film, adult.adultParentLookup([film])), false);
  });

  it('every clip marked (passed): no read of its own — it follows its clips', async () => {
    const film = await stitched([clip('a', 1, 'passed'), clip('b', 2, 'passed')]);
    assert.equal(adult.isGalleryEntryAwaitingPictureCheck(film), false);
  });

  it('a Cut film of unmarked shots is not held for a read of its own (unchanged)', () => {
    const mark = newEntryAdultMark(
      {
        derivedKind: 'film',
        cutRecipe: { shots: [{ entryId: 'a' }, { entryId: 'b' }] },
      },
      [clip('a', 1), clip('b', 2)]
    );
    assert.equal(mark, undefined);
  });
});

describe('Re-cut and "Used in" read a stitched film', () => {
  it('each clip lists the film; Re-cut cuts the same clips again, as a child of the film', async () => {
    const clips = [clip('a', 1, 'passed'), clip('b', 2, 'passed')].map(entry => ({
      ...entry,
      characterId: 'cast-1',
    }));
    const film = await stitched(clips);
    const { filmsUsingEntry } = await import('../gallery/used-in');
    for (const entry of clips) {
      assert.deepEqual(
        filmsUsingEntry(entry, [...clips, film]).map(use => [use.filmEntryId, use.title]),
        [[film.id, 'Stitched film · Walk · 2 clips']]
      );
    }
    assert.deepEqual(filmsUsingEntry(film, [...clips, film]), [], 'a film is not a shot');
    const { cutRecipeSummary } = await import('./cut-recipe');
    assert.equal(cutRecipeSummary(film.cutRecipe!), '2 shots · 2 clips · 720p');
    const { recutFilm } = await import('../film/recut');
    recutCalls.length = 0;
    await recutFilm({ entry: film, characterName: 'Cast', shape: 'vertical', quality: '720p' });
    assert.equal(recutCalls.length, 1);
    assert.deepEqual(
      (recutCalls[0]!.shots as Array<{ entryId?: string }>).map(shot => shot.entryId),
      ['a', 'b']
    );
    assert.equal(recutCalls[0]!.parentGalleryEntryId, film.id);
    assert.equal(recutCalls[0]!.characterId, 'cast-1');
  });
});

describe('the server holds a stitched film whose later clip is held', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  let upsertGalleryEntries: typeof import('../sqlite/gallery').upsertGalleryEntries;
  let closeStudioDb: typeof import('../sqlite/studio-db').closeStudioDb;
  let heldIndex: typeof import('../sqlite/adult-held');
  before(async () => {
    ({ upsertGalleryEntries } = await import('../sqlite/gallery'));
    ({ closeStudioDb } = await import('../sqlite/studio-db'));
    heldIndex = await import('../sqlite/adult-held');
  });
  beforeEach(() => {
    closeStudioDb();
    heldIndex.resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-stitch-marks-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  afterEach(() => {
    closeStudioDb();
    heldIndex.resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('pushed, then the later clip withheld: the film is held and its review link refused', async () => {
    const first = clip('a', 1, 'passed');
    const later = clip('b', 2, 'passed');
    const film = await stitched([first, later]);
    upsertGalleryEntries('', adult.galleryEntriesForSync([first, later, film]));
    // P3: the clips' passes were confirmed by the server's own check.
    const { serverConfirmed } = await import('../adult/server-release-test-helper');
    serverConfirmed('', first.id, later.id, film.id);
    heldIndex.resetAdultHeldRegisterCache();
    assert.equal(heldIndex.adultHeldIndexForUser(null).held({ entryId: film.id }), false);
    upsertGalleryEntries('', adult.galleryEntriesForSync([{ ...later, adultCheck: { state: 'withheld', at: 9 } }]));
    heldIndex.resetAdultHeldRegisterCache();
    assert.equal(heldIndex.adultHeldIndexForUser(null).held({ entryId: film.id }), true);
    const { POST } = await import('../../app/api/film/review/route');
    const response = await POST(
      new Request('http://castcut.test/api/film/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId: film.id }),
      })
    );
    assert.equal(response.status, 409);
  });
});
