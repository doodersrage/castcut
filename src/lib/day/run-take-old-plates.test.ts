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

/** The install's ComfyUI: not at the address the app starts with. */
const COMFY = 'http://127.0.0.1:8190';
process.env.COMFYUI_API_URL = COMFY;
const OLD_ADDRESS = '/api/gallery/media/session-plate-day?variant=original&v=5';
/** ComfyUI's input folder. */
const inputs = new Map<string, Buffer>();
let uploads: Buffer[] = [];
const askedOf = new Set<string>();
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
    askedOf.add(url.origin);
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
  (await import('../comfyui/comfy-input-upload-server')).forgetKnownComfyInputs();
  inputs.clear();
  for (const name of ['mara-kept.png', 'red-kept.png']) inputs.set(name, await plain('#ffffff'));
  inputs.set('mara-cutout.png', mara);
  inputs.set('red-cutout.png', inRed);
  [uploads, queued] = [[], 0];
});

/** The run's take of Mara's Shot in the outfit kept as `kept`, its cut-out saved as `plate`. */
async function takeOf(kept: 'mara' | 'red', plate: Record<string, string>, resumed = false) {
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
  const sentBundle = {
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
  // An older run picked up again: its bundle as it was stored.
  const { normalizeRunBundle } = await import('./run-bundle');
  const bundle = (
    resumed ? normalizeRunBundle(JSON.parse(JSON.stringify(sentBundle))) : sentBundle
  ) as unknown as { page: never };
  assert.equal(JSON.stringify(bundle.page).includes(OLD_ADDRESS), true);
  const result = await runServerTake(bundle as never, runTakeState(bundle.page), 'shot', {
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
    assert.deepEqual([...askedOf], [COMFY]);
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

it('an older run picked up again: its stored Shot renders its own Cast', async () => {
  const plate = { plateImageUrl: OLD_ADDRESS, plateImageFilename: 'mara-cutout.png' };
  assert.equal((await takeOf('mara', plate, true)).error, null);
  assert.deepEqual([sent(mara), sent(nora)], [true, false]);
});

it('an older run’s take checked again is compared with its own Cast', async () => {
  const { reportFromRecheck } = await import('./run-recheck');
  const { serverPictureIo } = await import('../media/picture-io-server');
  const report = reportFromRecheck({
    ...{ slot: {}, toolSettings: {}, leadNoun: 'woman', wardrobeLabel: '' },
    plate: { imageUrl: OLD_ADDRESS, filename: 'mara-cutout.png' },
  } as never);
  const read = await serverPictureIo({ comfyUrl: COMFY }).loadBlob([report.plate!.imageUrl!]);
  assert.equal(Buffer.from(await read.arrayBuffer()).equals(mara), true);
});

it('an older Shot opened and saved again keeps its address and its file’s name together', async () => {
  const { createScene, openScenePatch, recordSceneFromWorking } = await import('./scenes');
  const outfit = { plateImageUrl: OLD_ADDRESS, plateImageFilename: 'mara-cutout.png' };
  const slot = {
    ...{ id: 'evening' as const, label: 'Evening', location: 'kitchen', sceneHints: 'cooking' },
  };
  const shot = createScene({ ...{ castId: 'mara', name: 'Kitchen', id: 'shot', now: 1 }, slot, outfit });
  const cache = { scenes: [shot], activeSceneId: undefined } as never;
  const working = openScenePatch(cache, 'shot') as unknown as { slots: Array<Record<string, string>> };
  const edited = { ...working, slots: [{ ...working.slots[0]!, sceneHints: 'washing up' }] };
  const saved = recordSceneFromWorking(shot, edited as never, 9);
  assert.equal(saved.slot.sceneHints, 'washing up');
  assert.deepEqual(saved.outfit, outfit);
});

// Last: what is withheld stays so.
it('its file is withheld by the adult check: nothing is queued, and it says so', async () => {
  const { PLATE_NOT_LET_THROUGH } = await import('../gallery/shared-plate');
  const { upsertGalleryEntries } = await import('../sqlite/gallery');
  const { galleryEntriesForSync } = await import('../gallery/adult-check');
  const { sha256Hex } = await import('../gallery/adult-seal-server');
  upsertGalleryEntries(
    '',
    galleryEntriesForSync([
      {
        ...{ id: 'plate', promptId: 'p-plate', prompt: 'a portrait', status: 'completed' },
        ...{ queuedAt: 1, completedAt: 2, comfyUrl: COMFY },
        images: [{ filename: 'mara-cutout.png', subfolder: '', type: 'input' }],
        adultCheck: { state: 'withheld', at: 1, sha256: sha256Hex(mara) },
      } as never,
    ]) as never
  );
  const result = await takeOf('mara', {
    ...{ plateImageUrl: OLD_ADDRESS, plateImageFilename: 'mara-cutout.png' },
  });
  assert.equal(result.error, PLATE_NOT_LET_THROUGH);
  assert.deepEqual([queued, sent(mara), sent(nora)], [0, false, false]);
});
