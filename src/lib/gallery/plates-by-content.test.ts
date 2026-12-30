/**
 * What was saved while all Casts' plates of a tool had one address (shared-plate.ts): a Shot, a
 * Story or a Cast that names it renders its own picture, from the ComfyUI file saved beside it, or
 * stops and says why. The page's own steps run; the server is a stand-in that keeps plates as it
 * did then, the Casts are made up.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, it } from 'node:test';
import { installSyncTestBrowser, type SyncTestServer } from '../storage/sync-test-browser';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import type { CharacterRecord } from '../character/os';
import type { SavedScene, SceneToolCache } from '../day/scenes';

let browser: SyncTestServer;
/** What the server keeps, by entry, and what was last sent to ComfyUI. */
const keptFiles = new Map<string, string>();
let sentToEngine: string[] = [];
/** ComfyUI's input folder, and what each upload says it was made from. */
const inputs = new Map<string, string>();
let madeFrom: string[] = [];

before(() => {
  browser = installSyncTestBrowser();
  const others = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/gallery/media/persist') {
      const form = init!.body as FormData;
      const id = String(form.get('galleryEntryId'));
      keptFiles.set(id, await (form.get('file') as File).text());
      return Response.json({ url: `/api/gallery/media/${id}`, originalUrl: `/api/gallery/media/${id}?variant=original` });
    }
    const kept = /^\/api\/gallery\/media\/([^?]+)/.exec(url);
    if (kept) {
      const bytes = keptFiles.get(kept[1]!);
      return bytes === undefined ? new Response('', { status: 404 }) : new Response(bytes, { headers: { 'content-type': 'image/png' } });
    }
    if (url.startsWith('/api/comfyui/view?')) {
      const query = new URLSearchParams(url.split('?')[1]);
      const bytes = query.get('type') === 'input' ? inputs.get(query.get('filename')!) : undefined;
      return bytes === undefined
        ? Response.json({ error: 'ComfyUI view returned HTTP 404' }, { status: 502 })
        : new Response(bytes, { headers: { 'content-type': 'image/png' } });
    }
    if (url === '/api/comfyui/upload') {
      const body = init!.body;
      if (body instanceof FormData) madeFrom.push(String(body.get('sourceUrl')));
      const text =
        body instanceof FormData
          ? await (body.get('image') as File).text()
          : Buffer.from(String(JSON.parse(String(body)).image).replace(/^data:[^,]*,/, ''), 'base64').toString();
      sentToEngine.push(text);
      return Response.json({ name: 'sent.png' });
    }
    return others(input, init);
  }) as typeof fetch;
});
after(() => browser.restore());
beforeEach(() => {
  keptFiles.clear();
  inputs.clear();
  madeFrom = [];
  sentToEngine = [];
});

/** A tool keeps the plate it cut out, as its hook does. */
async function keepPlate(slot: 'day' | 'story' | 'fitting', who: string): Promise<string> {
  const { persistOwnedPlateImage, sessionPlateMediaId } = await import('./media-client');
  inputs.set(`${who}-cutout.png`, `cut-out of ${who}`);
  const url = await persistOwnedPlateImage({
    mediaId: sessionPlateMediaId(slot),
    file: new Blob([`cut-out of ${who}`], { type: 'image/png' }),
    filename: `${who}-cutout.png`,
  });
  assert.ok(url);
  return url;
}
async function queued(plate: { filename?: string; imageUrl?: string } | null | undefined) {
  const { resolveQueueInputImage } = await import('../queue/input-image');
  await resolveQueueInputImage({ filename: plate?.filename, imageUrl: plate?.imageUrl });
  return sentToEngine.at(-1);
}

it('a Shot opened again after another Cast’s plate was saved renders its own Cast', async () => {
  const { createScene, openScenePatch } = await import('../day/scenes');
  const { resolveDayPlate, resolveDayPlateForIsolate, resolveDayQueueIdentityPlate } = await import('../day/plate');
  const gallery = ['mara', 'nora'].map(
    who =>
      ({
        ...{ id: `keep-${who}`, promptId: `p-${who}`, prompt: '', status: 'completed', queuedAt: 1 },
        ...{ completedAt: 2, comfyUrl: 'http://127.0.0.1:8188' },
        images: [{ filename: `${who}-kept.png`, subfolder: '', type: 'output' }],
      }) as unknown as ComfyGalleryEntry
  );
  const cast = (who: string) =>
    ({
      ...{ id: who, name: who, activeLookId: 'look' },
      looks: [{ id: 'look', name: 'Look', keeperEntryIds: [`keep-${who}`] }],
    }) as unknown as CharacterRecord;
  const shot = async (who: string) =>
    createScene({
      ...{ castId: who, name: who, id: `shot-${who}`, now: 10 },
      slot: { id: 'evening', label: 'Evening', location: 'small kitchen', sceneHints: 'cooking' },
      outfit: {
        ...{ plateCharacterId: who, plateIsolateSourceKey: `keeper:${who}-kept.png` },
        ...{ plateImageFilename: `${who}-cutout.png`, plateImageUrl: await keepPlate('day', who) },
        plateOriginalFilename: `${who}-kept.png`,
      },
    });
  const scenes: SavedScene[] = [await shot('mara'), await shot('nora')];
  const cache = { scenes, activeSceneId: undefined } as unknown as SceneToolCache;
  const opened = { ...cache, ...openScenePatch(cache, 'shot-mara'), referenceIsolated: true };
  const character = cast('mara');
  const displayPlate = resolveDayPlateForIsolate({
    basePlate: resolveDayPlate({ character, gallery }),
    ...{ isolateSubject: true, cache: opened },
  });
  assert.equal(displayPlate?.isolated, true, 'the cut-out the Shot kept');
  assert.equal(await (await fetch(displayPlate!.imageUrl!)).text(), 'cut-out of mara', 'and shown');
  const plate = resolveDayQueueIdentityPlate({ character, displayPlate, preferCastPlate: false });
  assert.equal(await queued(plate), 'cut-out of mara');
  // Its copy is tied to the file it was read from, not to the address all plates had.
  assert.equal(madeFrom.every(url => url.startsWith('/api/comfyui/view?filename=mara-cutout.png')), true);
});

it('a Story opened again after another Cast’s photo was saved renders its own Cast', async () => {
  const library = await import('../story/roleplay-library');
  const { DEFAULT_ROLEPLAY_TOOL_CACHE } = await import('../play/settings');
  const { buildRoleplayQueueStillOptions } = await import('../story/roleplay-play-core');
  const story = async (who: string) =>
    library.upsertRoleplayLibrarySession(
      library.snapshotRoleplaySession(
        {
          ...DEFAULT_ROLEPLAY_TOOL_CACHE,
          ...{ playAs: 'photo', isolateSubject: true, referenceIsolated: true, characterName: who },
          ...{ referenceCharacterId: who, referenceImageFilename: `${who}-cutout.png` },
          referenceImageUrl: await keepPlate('story', who),
          story: [{ id: 'beat', at: 1, title: 'One', blurb: 'She waits at the station.' }],
        } as never,
        library.roleplayLibraryIdForCharacter(who)!
      )!
    );
  await story('mara');
  await story('nora');
  const { upsertCharacter } = await import('../character/os');
  upsertCharacter({ ...{ id: 'mara', name: 'mara', version: 1 }, updatedAt: 1 } as CharacterRecord);
  const result = library.resolveRoleplayContinueFromCharacter('mara');
  assert.equal(result.ok, true);
  const opened = result.ok ? result.cache : DEFAULT_ROLEPLAY_TOOL_CACHE;
  assert.equal(opened.referenceImageFilename, 'mara-cutout.png');
  const options = buildRoleplayQueueStillOptions({
    ...{ photoMode: true, isolateSubject: true, referenceIsolated: opened.referenceIsolated === true },
    ...{ filename: opened.referenceImageFilename, imageUrl: opened.referenceImageUrl },
  });
  assert.equal(
    await queued({ filename: options?.inputImageFilename, imageUrl: options?.inputImageUrl }),
    'cut-out of mara'
  );
});

/** What a picture saved then gives now: what is sent to the engine, or why it stops. */
async function rendersFrom(imageUrl: string, filename?: string) {
  return queued({ imageUrl, filename }).catch((error: Error) => `stopped: ${error.message}`);
}

it('two pictures of one Cast: each renders its own', async () => {
  const [first, second] = [await keepPlate('day', 'mara'), await keepPlate('day', 'mara-in-red')];
  assert.equal(await rendersFrom(first, 'mara-cutout.png'), 'cut-out of mara');
  assert.equal(await rendersFrom(second, 'mara-in-red-cutout.png'), 'cut-out of mara-in-red');
});

for (const slot of ['day', 'story', 'fitting'] as const)
  it(`${slot}: its file is gone from ComfyUI, or was never named: it stops and says so`, async () => {
    const { PLATE_FILE_GONE, PLATE_OWNER_UNKNOWN } = await import('./shared-plate');
    const address = await keepPlate(slot, 'mara');
    await keepPlate(slot, 'nora');
    assert.equal(await rendersFrom(address, 'mara-cutout.png'), 'cut-out of mara');
    sentToEngine = [];
    inputs.delete('mara-cutout.png');
    assert.equal(await rendersFrom(address, 'mara-cutout.png'), `stopped: ${PLATE_FILE_GONE}`);
    assert.equal(await rendersFrom(address), `stopped: ${PLATE_OWNER_UNKNOWN}`);
    assert.equal(sentToEngine.length, 0);
  });

it('cut out, or read by any other step: its own file, or it stops', async () => {
  const { collectIsolateSourceUrls, loadImageBlobFromUrls } = await import('../edit/isolate-subject');
  const { PLATE_FILE_GONE, PLATE_OWNER_UNKNOWN } = await import('./shared-plate');
  const imageUrl = await keepPlate('story', 'mara');
  await keepPlate('story', 'nora');
  const read = async (filename?: string) =>
    loadImageBlobFromUrls(collectIsolateSourceUrls({ imageUrl, filename })).then(
      blob => blob.text(),
      (error: Error) => error.message
    );
  assert.equal(await read('mara-cutout.png'), 'cut-out of mara');
  inputs.delete('mara-cutout.png');
  assert.equal(await read('mara-cutout.png'), PLATE_FILE_GONE);
  assert.equal(await read(), PLATE_OWNER_UNKNOWN);
});

it('a redo of such a take stops too, instead of going on with an older copy', async () => {
  const { refreshQueueImageParamsForRequeue } = await import('../queue/requeue-images');
  const sourceImageUrl = await keepPlate('day', 'mara');
  await keepPlate('day', 'nora');
  const redo = () =>
    refreshQueueImageParamsForRequeue({
      ...{ model: 'qwen-image-edit-2511', tool: 'day', sourceImageUrl },
      queueParams: { inputImageFilename: 'mara-cutout.png' },
    });
  await redo();
  assert.deepEqual(sentToEngine, ['cut-out of mara']);
  inputs.delete('mara-cutout.png');
  const { PLATE_FILE_GONE } = await import('./shared-plate');
  await assert.rejects(redo(), { message: PLATE_FILE_GONE });
});

it('a Cast made from such a Story, now or before, has its own picture', async () => {
  const { characterFromRoleplaySession } = await import('../play/cast');
  const { resolveFittingPlateFromCharacter } = await import('../character/plate');
  const { isSharedPlateUrl } = await import('./shared-plate');
  const imageUrl = await keepPlate('story', 'mara');
  await keepPlate('story', 'nora');
  const photo = { referenceImageUrl: imageUrl, referenceImageFilename: 'mara-cutout.png' };
  const made = characterFromRoleplaySession({
    ...{ id: 'story-mara', title: 'Mara', updatedAt: 1 },
    snapshot: { ...photo, referenceIsolated: true },
  } as never)!;
  assert.equal(isSharedPlateUrl(made.reference?.isolatedUrl), false);
  assert.equal(isSharedPlateUrl(made.ipAdapter?.imageUrl), false);
  const before = {
    ...{ id: 'mara', name: 'Mara', version: 1, updatedAt: 1 },
    reference: { isolatedUrl: imageUrl, isolatedFilename: 'mara-cutout.png', isolated: true },
  } as CharacterRecord;
  const { castPictureUrl } = await import('../cast/transfer-client');
  for (const cast of [made, before]) {
    const copied = await fetch(castPictureUrl(cast));
    assert.equal(await copied.text(), 'cut-out of mara', 'in a Cast file too');
    const plate = resolveFittingPlateFromCharacter(cast);
    assert.equal(await queued(plate), 'cut-out of mara');
  }
});

it('what is saved keeps its address, and is shown from its own file or not at all', async () => {
  const { plateUrl, shownPlateUrl, isSharedPlateUrl } = await import('./shared-plate');
  const imageUrl = await keepPlate('story', 'mara');
  const shown = shownPlateUrl(plateUrl(imageUrl, 'mara-cutout.png'));
  assert.equal(await (await fetch(shown)).text(), 'cut-out of mara');
  assert.equal(shownPlateUrl(plateUrl(imageUrl, '')), '');
  // A plate kept by its content, and any other picture, is what it was.
  for (const own of [
    `/api/gallery/media/session-plate-story-${'0a'.repeat(16)}?variant=original`,
    '/api/gallery/media/cast-plate-mara?variant=original',
    '/icon.svg',
  ]) {
    assert.equal(isSharedPlateUrl(own), false);
    assert.equal(shownPlateUrl(plateUrl(own, 'mara-cutout.png')), own);
  }
  for (const old of ['https://home.example/api/gallery/media/session-plate-day?v=3', 'session-plate-day'])
    assert.equal(isSharedPlateUrl(old), old.startsWith('https'));
});

it('a scan and a size are not read from an address that could be another Cast’s', async () => {
  const { resolveStillFileForVisionScan } = await import('../vision/scan-still');
  const { probeImageUrlDimensions } = await import('../storage/browser-image-dimensions');
  const { PLATE_OWNER_UNKNOWN } = await import('./shared-plate');
  const address = await keepPlate('story', 'mara');
  await assert.rejects(resolveStillFileForVisionScan({ urls: [address] }), {
    message: PLATE_OWNER_UNKNOWN,
  });
  const loads = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = (async (...input: Parameters<typeof fetch>) => {
    asked += 1;
    return loads(...input);
  }) as typeof fetch;
  try {
    assert.equal(await probeImageUrlDimensions(address), null);
  } finally {
    globalThis.fetch = loads;
  }
  assert.equal(asked, 0);
});

it('kept pictures are named by an address of their own only', async () => {
  const os = await import('../character/os');
  const library = await import('../story/roleplay-library');
  const { downloadCastBundle } = await import('../cast/bundle-client');
  const imageUrl = await keepPlate('story', 'mara');
  await keepPlate('story', 'nora');
  const own = `/api/gallery/media/session-plate-story-${'0a'.repeat(16)}?variant=original`;
  os.upsertCharacter({ id: 'mara', name: 'Mara', version: 1, updatedAt: 1 } as CharacterRecord);
  library.upsertRoleplayLibrarySession({
    ...{ id: library.roleplayLibraryIdForCharacter('mara'), title: 'Mara', updatedAt: 1 },
    snapshot: {
      story: [{ id: 'beat', title: 'The door', at: 1 }],
      ...{ referenceImageUrl: imageUrl, referenceImageFilename: 'plates/mara-cutout.png' },
      ...{ referenceOriginalUrl: own, referenceOriginalFilename: 'mara-photo.png' },
    },
  } as never);
  const loads = globalThis.fetch;
  let asked: { galleryEntryIds: string[]; comfyFiles: unknown[] } | null = null;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (String(input) !== '/api/storage/media-backup') return loads(input, init);
    asked = JSON.parse(String(init!.body));
    return Response.json({ error: 'stopped here' }, { status: 500 });
  }) as typeof fetch;
  try {
    await assert.rejects(downloadCastBundle('mara', { includeStills: false }), /stopped here/);
  } finally {
    globalThis.fetch = loads;
  }
  assert.deepEqual(asked!.galleryEntryIds, [`session-plate-story-${'0a'.repeat(16)}`]);
  assert.deepEqual(asked!.comfyFiles, [
    { filename: 'mara-cutout.png', subfolder: 'plates', type: 'input' },
  ]);
});

it('a small picture of a Cast, and a new plate made from its first one: its own file', async () => {
  const { castPlateThumbUrl } = await import('../character/plate-thumb');
  const { castOriginalPlate } = await import('../look/outfit-plate');
  const { resolveQueueInputImageFilename } = await import('../queue/input-image');
  const url = await keepPlate('story', 'mara');
  await keepPlate('story', 'nora');
  const cast = (name?: string) =>
    ({
      ...{ id: 'mara', name: 'Mara', version: 1, updatedAt: 1 },
      reference: { originalUrl: url, originalFilename: name },
      ipAdapter: { imageUrl: url, imageFilename: name },
    }) as CharacterRecord;
  assert.equal(castPlateThumbUrl(cast()), '');
  const small = await fetch(castPlateThumbUrl(cast('mara-cutout.png')));
  assert.equal(await small.text(), 'cut-out of mara');
  sentToEngine = [];
  await resolveQueueInputImageFilename({ imageUrl: castOriginalPlate(cast('mara-cutout.png'))!.imageUrl });
  assert.deepEqual(sentToEngine, ['cut-out of mara']);
});

it('a picture whose check could not start says what the server said', async () => {
  const { pictureNotRead, PLATE_FILE_GONE } = await import('./shared-plate');
  const said = async (error: string, status: number) =>
    (await pictureNotRead(Response.json({ error }, { status }))).message;
  assert.equal(await said('Its check could not be started.', 503), 'Its check could not be started.');
  assert.equal(await said('Not found.', 404), PLATE_FILE_GONE);
});
