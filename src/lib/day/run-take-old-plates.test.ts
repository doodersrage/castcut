/**
 * A server run's take of a Shot saved while all Casts' plates had one address (shared-plate.ts):
 * it renders the Shot's own cut-out, from the ComfyUI file saved beside that address, or it stops
 * and says why. ComfyUI and the queue are stand-ins, the Cast is made up.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, it, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-run-old-plates-'));
process.env.CASTCUT_INPUT_STORE_DIR = path.join(scratch, 'comfy-inputs');
process.env.PROMPT_DATA_DIR = scratch;
process.env.LLM_API_BASE_URL = 'http://127.0.0.1:9/v1';

const COMFY = 'http://127.0.0.1:8188';
const OLD_ADDRESS = '/api/gallery/media/session-plate-day?variant=original&v=5';
/** ComfyUI's input folder. */
const inputs = new Map<string, Buffer>();
let uploads: Buffer[] = [];
let queued = 0;
const plain = (background: string) =>
  sharp({ create: { width: 64, height: 96, channels: 3, background } }).png().toBuffer();
let mara: Buffer;
let inRed: Buffer;
let nora: Buffer;

const original = globalThis.fetch;
const comfy = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input), 'http://app');
  if (url.pathname === '/view') {
    const file = inputs.get(url.searchParams.get('filename') ?? '');
    return file
      ? new Response(init?.method === 'HEAD' ? null : new Uint8Array(file), {
          headers: { 'content-type': 'image/png' },
        })
      : new Response(null, { status: 404 });
  }
  if (url.pathname === '/upload/image' && init?.method === 'POST') {
    const sent = (init.body as FormData).get('image') as File;
    const bytes = Buffer.from(await sent.arrayBuffer());
    uploads.push(bytes);
    inputs.set(sent.name, bytes);
    return Response.json({ name: sent.name, subfolder: '', type: 'input' });
  }
  return new Response(null, { status: 404 });
}) as typeof fetch;

before(async () => {
  globalThis.fetch = comfy;
  [mara, inRed, nora] = await Promise.all(['#335577', '#aa2222', '#22aa44'].map(plain)) as [Buffer, Buffer, Buffer];
  // What the old address gives now: the plate that was saved last, another Cast's.
  const { persistGalleryOriginalFile } = await import('../gallery/media-store');
  persistGalleryOriginalFile({
    ...{ userId: null, entryId: 'session-plate-day', index: 0, buffer: nora },
    ...{ contentType: 'image/png', filename: 'plate.png' },
  });
});
after(() => {
  globalThis.fetch = original;
  fs.rmSync(scratch, { recursive: true, force: true });
});
beforeEach(async () => {
  inputs.clear();
  for (const name of ['mara-kept.png', 'red-kept.png']) inputs.set(name, await plain('#ffffff'));
  inputs.set('mara-cutout.png', mara);
  inputs.set('red-cutout.png', inRed);
  [uploads, queued] = [[], 0];
});

/** The run's take of Mara's Shot in the outfit kept as `kept`, its cut-out saved as `plate`. */
async function takeOf(kept: 'mara' | 'red', plate: Record<string, string>) {
  const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import('../settings/cache');
  const { loadComfyUiSettings } = await import('../comfyui/settings');
  const { loadQueueParamsSettings } = await import('../queue/params-settings');
  const { runServerTake, runTakeState } = await import('./run-take-server');
  const { dayPlateSourceKey, resolveDayPlate } = await import('./plate');
  const gallery = [
    {
      ...{ id: 'keep', promptId: 'p-keep', prompt: '', status: 'completed', queuedAt: 1 },
      ...{ completedAt: 2, comfyUrl: COMFY },
      images: [{ filename: `${kept}-kept.png`, subfolder: '', type: 'output' }],
    },
  ] as never[];
  const cast = {
    ...{ id: 'mara', name: 'Mara', version: 1, updatedAt: 1, activeLookId: 'look' },
    ...{ descriptor: 'a woman in her thirties with short dark hair', traits: { sex: 'woman' } },
    looks: [{ id: 'look', name: 'Look', keeperEntryIds: ['keep'] }],
  } as never;
  const shared = { ...DEFAULT_SHARED_SETTINGS, activeCharacterId: 'mara' };
  normalizeSharedSettingsInPlace(shared);
  const outfit = {
    ...{ plateCharacterId: 'mara', plateOriginalFilename: `${kept}-kept.png` },
    plateIsolateSourceKey: dayPlateSourceKey(resolveDayPlate({ character: cast, gallery })),
    ...plate,
  };
  const slot = {
    ...{ id: 'evening', label: 'Evening', location: 'small kitchen' },
    sceneHints: 'stirring a pot of risotto at the stove',
  };
  const shot = {
    ...{ id: 'shot', castId: 'mara', name: 'Kitchen', slot, dayMood: 'everyday', takes: [] },
    ...{ createdAt: 1, updatedAt: 2, outfit },
  };
  const sceneTool = {
    ...{ isolateSubject: true, referenceIsolated: true, scenes: [shot], activeSceneId: 'shot' },
    ...{ slots: [slot], stills: [], stillsCharacterId: 'mara', dayMood: 'everyday', ...outfit },
  };
  const saved = JSON.stringify(sceneTool);
  const bundle = {
    ...{ version: 1, runId: 'run', castId: 'mara', capturedAt: 1, cast: [cast], scenes: [] },
    settings: {
      ...{ model: shared.model, intimateEnabled: false, allowCompanions: false },
      ...{ bestEnginePerPose: false, clothingGender: 'women' },
    },
    pagePlate: { hasPlate: true, plateSource: 'keeper' },
    metrics: { weakLayouts: [] },
    queue: {
      ...{ shared, comfyUi: loadComfyUiSettings(), workflowFiles: [], samplerMemory: {} },
      queueParams: loadQueueParamsSettings(),
    },
    page: { sceneTool, gallery, leanChrome: false, locations: [], poseLibrary: [] },
  } as never;
  const page = { sceneTool, gallery, leanChrome: false, locations: [], poseLibrary: [] } as never;
  const result = await runServerTake(bundle, runTakeState(page), 'shot', {
    ...{ comfyUrl: COMFY, appOrigin: 'http://app', inventory: null, catalog: [] as never },
    dressPlateStore: { all: () => [], find: () => null, save: () => undefined },
    fetchImpl: comfy,
    sleep: async () => undefined,
    status: async promptId => ({ promptId, status: 'completed', comfyUrl: COMFY, images: [] }) as never,
    queue: async () => ({ ok: true, promptId: `job-${(queued += 1)}` }) as never,
  });
  assert.equal(JSON.stringify(sceneTool), saved, 'what was saved is as it was');
  return result;
}
const sent = (picture: Buffer) => uploads.some(each => each.equals(picture));

it('it renders the Shot’s own Cast, and each of two pictures of that Cast is its own', async () => {
  for (const [kept, own, other] of [
    ['mara', mara, inRed],
    ['red', inRed, mara],
  ] as const) {
    uploads = [];
    const result = await takeOf(kept, {
      ...{ plateImageUrl: OLD_ADDRESS, plateImageFilename: `${kept}-cutout.png` },
    });
    assert.equal(result.error, null);
    assert.ok(queued > 0);
    assert.deepEqual([sent(own), sent(other), sent(nora)], [true, false, false], kept);
  }
});

it('its file is gone from ComfyUI: nothing is queued, and it says so', async () => {
  const { PLATE_FILE_GONE } = await import('../gallery/shared-plate');
  inputs.delete('mara-cutout.png');
  const result = await takeOf('mara', {
    ...{ plateImageUrl: OLD_ADDRESS, plateImageFilename: 'mara-cutout.png' },
  });
  assert.equal(result.error, PLATE_FILE_GONE);
  assert.deepEqual([queued, sent(nora)], [0, false]);
});

it('no file name was saved: nothing is queued, and it says so', async () => {
  const { PLATE_OWNER_UNKNOWN } = await import('../gallery/shared-plate');
  const result = await takeOf('mara', { plateImageUrl: OLD_ADDRESS });
  assert.equal(result.error, PLATE_OWNER_UNKNOWN);
  assert.deepEqual([queued, sent(nora)], [0, false]);
});
