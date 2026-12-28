/**
 * An upscale, an area fix and a crop of a take are kept under entries of their own, or not at all:
 * none of them asks the server to save anything under the take, so its kept copy stays. The page's
 * own steps run; ComfyUI, the engine and the canvas are stand-ins.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, it, mock } from 'node:test';
import { installSyncTestBrowser, type SyncTestServer } from '../storage/sync-test-browser';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const TAKE = {
  ...{ id: 'the-take', promptId: 'job-1', prompt: 'a red coat', tool: 'day', status: 'completed' },
  ...{ queuedAt: 1, completedAt: 2, comfyUrl: 'http://127.0.0.1:8188', model: 'z-image-turbo' },
  images: [{ filename: 'take_00001_.png', subfolder: '', type: 'output' }],
  durableOriginalPath: 'kept/the-take/original',
  adultCheck: { state: 'passed', at: 1 },
} as unknown as ComfyGalleryEntry;

let browser: SyncTestServer;
/** The entries a save was asked for. */
let savedUnder: string[] = [];

before(async () => {
  browser = installSyncTestBrowser();
  const others = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (String(input) !== '/api/gallery/media/persist') return others(input, init);
    const id = JSON.parse(String(init?.body)).galleryEntryId as string;
    savedUnder.push(id);
    return Response.json({ path: `kept/${id}/thumb`, originalPath: `kept/${id}/original` });
  }) as typeof fetch;
  // The engine takes the job; its picture is named by the test.
  const input = await import('../queue/input-image');
  mock.module('../queue/input-image', {
    namedExports: { ...input, resolveQueueInputImageFilename: async () => 'sent.png' },
  });
  const engine = await import('../engine');
  mock.module('../engine', {
    namedExports: {
      ...engine,
      getEngineAdapter: (tool?: string) => ({
        ...engine.getEngineAdapter(tool),
        postPrompt: async () => ({
          ...{ ok: true, promptId: 'job-upscale', engineId: 'comfyui' },
          releaseLiveSocket: () => {},
        }),
      }),
    },
  });
  const poller = await import('./comfyui-gallery-poller');
  mock.module('./comfyui-gallery-poller', {
    namedExports: { ...poller, scheduleComfyGalleryPoll: async () => undefined },
  });
});
after(() => browser.restore());

const gallery = () => import('./comfyui-gallery');
const settled = async () => {
  for (let i = 0; i < 30; i += 1) await new Promise(resolve => setImmediate(resolve));
};
beforeEach(async () => {
  savedUnder = [];
  (await gallery()).saveComfyGallery([TAKE], { skipMaintenance: true });
});
const theTakeIsAsBefore = async () => {
  const take = (await gallery()).loadComfyGallery().find(entry => entry.id === TAKE.id);
  assert.equal(take?.durableOriginalPath, TAKE.durableOriginalPath);
  assert.equal(take?.images[0]?.filename, 'take_00001_.png');
  assert.equal(savedUnder.includes(TAKE.id), false);
};

it('an upscale of a take is a new entry, saved under that', async () => {
  const { requeueUpscaleFromGalleryEntry } = await import('../comfyui/requeue');
  const queued = await requeueUpscaleFromGalleryEntry(TAKE, { qualityProfile: 'max', force: true });
  assert.deepEqual([queued.ok, queued.error], [true, undefined]);
  const { loadComfyGallery, updateComfyGalleryEntryById } = await gallery();
  const made = loadComfyGallery().find(entry => entry.promptId === 'job-upscale')!;
  assert.deepEqual([made.derivedKind, made.parentGalleryEntryId], ['upscale', TAKE.id]);
  // It lands.
  updateComfyGalleryEntryById(made.id, {
    ...{ status: 'completed', completedAt: 3, adultCheck: { state: 'passed', at: 3 } },
    images: [{ filename: 'upscale_00001_.png', subfolder: '', type: 'output' }],
  });
  const { persistCompletedGalleryMedia } = await import('./comfyui-gallery-client');
  await persistCompletedGalleryMedia(loadComfyGallery().find(entry => entry.id === made.id)!);
  await settled();
  assert.deepEqual(savedUnder, [made.id]);
  await theTakeIsAsBefore();
});

it('an area fix of a take is a new entry, saved under that', async () => {
  const { recordFixAreaInGallery } = await import('../edit/fix-area-gallery');
  const made = await recordFixAreaInGallery(TAKE, {
    ...{ promptId: 'job-fix', adultCheck: 'passed', text: 'her collar' },
    image: { filename: 'fix_00001_.png', subfolder: '', type: 'output' },
  } as never);
  await settled();
  assert.equal(made?.parentGalleryEntryId, TAKE.id);
  assert.deepEqual(savedUnder, [made!.id]);
  await theTakeIsAsBefore();
});

it('a crop of a take for a film is only in the cut: nothing is saved', async t => {
  mock.module('../face/locate-client', {
    namedExports: {
      locateFaceOnPlateBlob: async () => ({
        available: true,
        face: { x: 0.45, y: 0.2, width: 0.1, height: 0.1 },
      }),
    },
  });
  const page = globalThis as unknown as Record<string, unknown>;
  const was = [page.document, page.createImageBitmap, globalThis.fetch] as const;
  t.after(() => {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: was[0] });
    page.createImageBitmap = was[1];
    globalThis.fetch = was[2];
  });
  const canvas = {
    getContext: () => ({ drawImage: () => {} }),
    toDataURL: () => 'data:image/jpeg;base64,AAAA',
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => canvas },
  });
  page.createImageBitmap = async () => ({ width: 900, height: 1200, close: () => {} });
  globalThis.fetch = (async (input: string, init?: RequestInit) =>
    String(input).startsWith('/api/comfyui/view')
      ? new Response(new Uint8Array([1]))
      : was[2](input, init)) as typeof fetch;
  const url = '/api/comfyui/view?filename=take_00001_.png&subfolder=&type=output';
  const { frameCutStills } = await import('../film/cut-media');
  const { shots, notes } = await frameCutStills([
    { title: 'One', kind: 'still', url, entryId: TAKE.id, framing: 'close' },
  ]);
  await settled();
  assert.deepEqual(notes, []);
  assert.deepEqual([shots[0]!.url, shots[0]!.cutFrom], ['data:image/jpeg;base64,AAAA', url]);
  assert.deepEqual(savedUnder, []);
  await theTakeIsAsBefore();
});
