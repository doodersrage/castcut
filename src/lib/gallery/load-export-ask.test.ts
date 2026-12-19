/**
 * The page-built saves load the server ask on demand (load-export-ask.ts, #565). When that load
 * fails, the save fails closed: nothing is fetched, no file is built or saved, and the error
 * reaches the caller.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

const loadFailed = new Error('chunk load failed');
const loadGalleryExportAsk = mock.fn(async () => {
  throw loadFailed;
});
const loadPageExportHeld = mock.fn(async () => {
  throw loadFailed;
});
mock.module('./load-export-ask', { namedExports: { loadGalleryExportAsk, loadPageExportHeld } });

const buildZipBlob = mock.fn((_files: unknown) => new Blob(['zip']));
mock.module('./zip-core', { namedExports: { buildZipBlob } });

function entry(id: string): ComfyGalleryEntry {
  return {
    id,
    promptId: `prompt-${id}`,
    prompt: 'a courier',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
  } as ComfyGalleryEntry;
}

const realFetch = globalThis.fetch;
const realDocument = globalThis.document;
const realCreate = URL.createObjectURL;
let fetched: string[] = [];
let saved = 0;

const recordingFetch = (async (input: string | URL | Request) => {
  fetched.push(String(input));
  return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
}) as typeof fetch;

beforeEach(() => {
  fetched = [];
  saved = 0;
  buildZipBlob.mock.resetCalls();
  loadGalleryExportAsk.mock.resetCalls();
  loadPageExportHeld.mock.resetCalls();
  globalThis.fetch = recordingFetch;
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => ({
        click: () => {
          saved += 1;
        },
        href: '',
        download: '',
      }),
    },
  });
  URL.createObjectURL = () => {
    saved += 1;
    return 'blob:saved';
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (realDocument === undefined) delete (globalThis as { document?: unknown }).document;
  else Object.defineProperty(globalThis, 'document', { configurable: true, value: realDocument });
  URL.createObjectURL = realCreate;
});

/** Runs the save; checks nothing left the page first, then that the load's error reached here. */
async function assertFailsClosed(
  save: () => Promise<unknown>,
  loader: { mock: { callCount(): number } }
) {
  let error: unknown = null;
  try {
    await save();
  } catch (caught) {
    error = caught;
  }
  assert.equal(loader.mock.callCount(), 1, 'the ask was loaded');
  assert.deepEqual(fetched, [], 'nothing fetched');
  assert.equal(buildZipBlob.mock.callCount(), 0, 'no file built');
  assert.equal(saved, 0, 'nothing saved');
  assert.equal(error, loadFailed, "the load's error reaches the caller");
}

describe('the server ask fails to load: the save fails closed', async () => {
  const { downloadGalleryZipBundle } = await import('./zip-export');
  const { downloadLoraDatasetZip } = await import('./lora-dataset-export');
  const { downloadRoleplayUrl } = await import('../story/roleplay-export');

  it('Gallery ZIP (loadGalleryExportAsk)', async () => {
    await assertFailsClosed(
      () => downloadGalleryZipBundle([entry('a'), entry('b')], { fetcher: recordingFetch }),
      loadGalleryExportAsk
    );
  });

  it('LoRA dataset export', async () => {
    await assertFailsClosed(() => downloadLoraDatasetZip([entry('a'), entry('b')]), loadPageExportHeld);
  });

  it('Story single download', async () => {
    const url = '/api/comfyui/view?filename=a.png&subfolder=&type=output';
    await assertFailsClosed(
      () => downloadRoleplayUrl(url, 'a.png', { fetcher: recordingFetch }),
      loadPageExportHeld
    );
  });
});
