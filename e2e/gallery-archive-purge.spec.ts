import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { crc32, deflateSync } from 'node:zlib';
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL, startFakeComfyUi } from './helpers/fake-comfyui';
import { replaceGalleryIdb, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiGet, apiPost, apiPut } from './helpers/read-retry';
import { isolateServerStorage } from './helpers/storage';

/**
 * Archive & purge in a real page: the ZIP is downloaded by the browser, the question comes after
 * it, and only a take whose every picture is in the ZIP leaves the Gallery, here and on the server.
 *
 * Uses the test server's real storage (no isolateServerStorage), so the server's own Gallery can be
 * read. Other specs' takes there stay out of this page, and this spec's are deleted at the end.
 */

const DOWNLOAD = /\/api\/gallery\/archive\/[^/]+\/download/;
/** Added to a picture so its ZIP is far larger than what the connection holds in its buffers. */
const LARGE = 24_000_000;
const STOPPED =
  'The ZIP download stopped before it finished. Nothing was removed. Use Finish purge to download it again.';

/** A real picture of one colour, so each is told from the others by its bytes. */
function picture([r, g, b]: [number, number, number], size = 320): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from([r, g, b]))]);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.concat(Array<Buffer>(size).fill(row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The files in a ZIP that stores them uncompressed, as Castcut's does, read from its own index. */
function filesInZip(zip: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  expect(end, 'the ZIP has its index: it is whole').toBeGreaterThan(-1);
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const bytes = zip.subarray(from, from + size);
    expect(crc32(bytes), `${name} is intact`).toBe(zip.readUInt32LE(at + 16));
    files.set(name, bytes);
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

type StoredTake = { id: string };

async function readServer<T>(page: Page, namespace: string): Promise<T | null> {
  const response = await apiPut(page.request, `/api/storage?namespace=${namespace}`, {
    headers: e2eApiHeaders(),
  });
  expect(response.ok(), `read ${namespace}`).toBe(true);
  return ((await response.json()) as { data?: T | null }).data ?? null;
}

async function writeServer(page: Page, namespace: string, data: unknown[]): Promise<void> {
  const response = await apiPost(page.request, '/api/storage', {
    headers: { ...e2eApiHeaders(), 'Content-Type': 'application/json' },
    data: { namespace, data },
  });
  expect(response.ok(), `write ${namespace}`).toBe(true);
}

/** Which of this run's takes the server's stored Gallery holds. */
const serverIds = async (page: Page) =>
  ((await readServer<StoredTake[]>(page, 'comfy-gallery')) ?? [])
    .map(take => take.id)
    .filter(id => made.includes(id))
    .sort();

/**
 * Between the browser and the server for the ZIP only: passes on its first part, then `stall`s or
 * `drop`s both ends. (Not a held route: a page waiting for a navigation to answer can't be read.)
 */
async function relayZip(page: Page, baseURL: string, then: 'stall' | 'drop') {
  const FIRST_PART = 1_000_000;
  let passed = 0;
  let stalled: http.IncomingMessage | null = null;
  const relay = http.createServer((req, res) => {
    const headers = { ...req.headers, host: new URL(baseURL).host };
    const upstream = http.get(new URL(req.url ?? '/', baseURL), { headers }, from => {
      res.writeHead(from.statusCode ?? 502, from.headers);
      from.on('data', (chunk: Buffer) => {
        const first = passed < FIRST_PART;
        passed += chunk.length;
        res.write(chunk);
        if (!first || passed < FIRST_PART) return;
        if (then === 'stall') {
          stalled = from.pause();
        } else {
          upstream.destroy();
          res.destroy();
        }
      });
      from.on('end', () => res.end());
    });
    upstream.on('error', () => res.destroy());
  });
  await new Promise<void>(resolve => relay.listen(0, '127.0.0.1', resolve));
  const { port } = relay.address() as AddressInfo;
  await page.route(DOWNLOAD, route => {
    const url = new URL(route.request().url());
    url.port = String(port);
    return route.continue({ url: url.href });
  });
  return {
    passed: () => passed,
    stalled: () => stalled !== null,
    goOn: () => stalled?.resume(),
    close: async () => {
      await page.unroute(DOWNLOAD);
      relay.closeAllConnections();
      await new Promise(resolve => relay.close(resolve));
    },
  };
}

const question = (page: Page) => page.getByRole('alertdialog', { name: 'Is the ZIP saved?' });
const result = (page: Page) => page.getByTestId('gallery-requeue-status');
const card = (page: Page, prompt: string) => page.getByRole('article').filter({ hasText: prompt });

const WHOLE = 'Harbour at dusk';
const PARTLY = 'Paper lanterns in the rain';

let comfy: Awaited<ReturnType<typeof startFakeComfyUi>> | null = null;
/** The ids of the takes this run put on the server. */
let made: string[] = [];

/** A render queued through the app and finished, so the app knows who made its picture: its file. */
async function render(page: Page): Promise<string> {
  const response = await apiPost(page.request, '/api/comfyui', {
    headers: e2eApiHeaders(),
    data: {
      prompt: 'a picture',
      model: 'qwen-image-2512',
      comfy: {
        workflowJson: JSON.stringify({
          '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'm.safetensors' } },
          '3': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'castcut' } },
        }),
      },
    },
  });
  expect(response.ok(), 'queue a render').toBe(true);
  const { promptId } = (await response.json()) as { promptId: string };
  type Status = { status?: string; images?: { filename: string }[] };
  let status: Status = {};
  await expect
    .poll(
      async () => {
        const url = `/api/comfyui/status?promptId=${promptId}`;
        status = (await (await apiGet(page.request, url, { headers: e2eApiHeaders() })).json()) as Status;
        return status.status;
      },
      { timeout: 30_000 }
    )
    .toBe('completed');
  return status.images![0]!.filename;
}

/** The two takes on the server and in the page: one whole, one with a picture nobody can read. */
async function openGallery(page: Page, over: { padding?: number } = {}) {
  const run = randomUUID().slice(0, 8);
  const ids = { whole: `e2e-purge-whole-${run}`, partly: `e2e-purge-partly-${run}` };
  const harbour = [picture([38, 70, 120]), picture([226, 132, 74])];
  if (over.padding) harbour[1] = Buffer.concat([harbour[1]!, randomBytes(over.padding)]);
  const lantern = picture([170, 40, 52]);
  const files: Record<string, Buffer | null> = {};
  comfy = await startFakeComfyUi({
    port: Number(new URL(FAKE_COMFY_URL).port),
    renderMs: 0,
    files,
  });
  await ensureAuthenticated(page);
  const pictures: string[] = [];
  for (const bytes of [...harbour, lantern, null]) {
    const file = await render(page);
    files[file] = bytes;
    pictures.push(file);
  }
  const now = Date.now();
  const take = (id: string, prompt: string, files: string[], age: number) => ({
    id,
    promptId: `job-${id}`,
    prompt,
    model: 'qwen-image-2512',
    tool: 'topics',
    comfyUrl: FAKE_COMFY_URL,
    status: 'completed',
    queuedAt: now - age,
    completedAt: now - age,
    images: files.map(filename => ({ filename, subfolder: '', type: 'output' })),
  });

  made = [ids.partly, ids.whole].sort();
  await writeServer(page, 'comfy-gallery', [
    take(ids.whole, WHOLE, pictures.slice(0, 2), 0),
    take(ids.partly, PARTLY, pictures.slice(2), 1_000),
  ]);
  // The page pulls only this run's takes: another spec may have left its own on the server.
  await page.route(/\/api\/storage\?.*namespace=comfy-gallery/, async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    const takes = (await readServer<StoredTake[]>(page, 'comfy-gallery')) ?? [];
    return route.fulfill({ json: { data: takes.filter(({ id }) => made.includes(id)) } });
  });
  // The startup sync is off in tests until this is set (AutoStorageSyncInit).
  await page.evaluate(() => window.localStorage.setItem('castcut-e2e-startup-sync', '1'));
  const pulled = page.waitForResponse(
    response =>
      response.request().method() === 'PUT' && response.url().includes('namespace=settings-cache'),
    { timeout: 45_000 }
  );
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);
  await pulled;
  await expect(card(page, WHOLE)).toHaveCount(1, { timeout: 30_000 });
  await expect(card(page, PARTLY)).toHaveCount(1);
  return { ids, harbour, lantern };
}

async function cleanUp(page: Page, action: 'gallery-archive-purge' | 'gallery-finish-purge') {
  await dismissBlockingOverlays(page);
  await page.getByRole('tab', { name: 'Manage', exact: true }).click();
  await page.getByTestId('gallery-cleanup-menu').click();
  await page.getByTestId(action).click();
  // Its first question.
  await expect(
    page.getByRole('alertdialog', { name: /^(Archive 2 entries|Finish the purge)/ })
  ).toBeVisible();
  await page.getByTestId('confirm-dialog-confirm').click();
}

/** Both takes are still in the page and on the server. */
async function expectNothingRemoved(page: Page) {
  await expect(card(page, WHOLE)).toHaveCount(1);
  await expect(card(page, PARTLY)).toHaveCount(1);
  expect(await serverIds(page)).toEqual(made);
}

/** Only the whole take has gone, from the page and from the server. */
async function expectOnlyWholeRemoved(page: Page, ids: { partly: string }) {
  await expect(card(page, WHOLE)).toHaveCount(0);
  await expect(card(page, PARTLY)).toHaveCount(1);
  await expect.poll(() => serverIds(page), { timeout: 45_000 }).toEqual([ids.partly]);
}

async function savedZip(testInfo: TestInfo, download: { saveAs(path: string): Promise<void> }) {
  const path = testInfo.outputPath('saved.zip');
  await download.saveAs(path);
  return readFileSync(path);
}

test.beforeEach(() => {
  test.setTimeout(150_000);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  // Leave the app first: an open page would push its own list over this.
  await page.goto('/manifest.json');
  const deleted = (await readServer<string[]>(page, 'gallery-deleted-ids')) ?? [];
  await writeServer(page, 'gallery-deleted-ids', [...new Set([...deleted, ...made])]);
  expect(await serverIds(page)).toEqual([]);
  made = [];
  await comfy?.close();
  comfy = null;
});

test('the ZIP downloads, then the question, then only the take that is all in it goes', async ({
  page,
  baseURL,
}, testInfo) => {
  const { ids, harbour, lantern } = await openGallery(page, { padding: LARGE });
  const relay = await relayZip(page, baseURL!, 'stall');

  const downloading = page.waitForEvent('download');
  await cleanUp(page, 'gallery-archive-purge');
  const download = await downloading;
  await expect.poll(() => relay.stalled(), { timeout: 30_000 }).toBe(true);
  // Partway: several of the page's looks at how far it has got (every 0.4 s), and no question.
  await page.waitForTimeout(2_000);
  await expect(result(page)).toContainText('Downloading ZIP…');
  await expect(question(page)).toHaveCount(0);
  relay.goOn();
  const zip = await savedZip(testInfo, download);
  expect(await download.failure()).toBeNull();
  await relay.close();
  const files = [...filesInZip(zip).values()];
  for (const [what, bytes] of [
    ['the first picture of the whole take', harbour[0]!],
    ['the second picture of the whole take', harbour[1]!],
    ['the readable picture of the other', lantern],
  ] as const) {
    expect(
      files.some(file => file.equals(bytes)),
      what
    ).toBe(true);
  }

  await expect(question(page)).toBeVisible({ timeout: 15_000 });
  await expect(question(page)).toContainText(
    `Check that ${download.suggestedFilename()} is in your downloads and opens. Then remove this take from the Gallery. Only the newest 200 can be restored from Recently deleted.`
  );
  // Longer than the wait before the page sends a change to the server (auto-storage-sync.ts, 5 s).
  await page.waitForTimeout(7_000);
  await expectNothingRemoved(page);

  await question(page).getByRole('button', { name: 'Remove 1 take' }).click();
  await expect(result(page)).toContainText(
    'then purged 1; 1 kept. 1 take kept in the Gallery: not all of its pictures are in the ZIP.'
  );
  await expectOnlyWholeRemoved(page, ids);
});

test('“Keep them” removes nothing, a reload doesn’t start again, and Finish purge still works', async ({
  page,
}) => {
  const { ids } = await openGallery(page);
  let downloads = 0;
  page.on('download', () => (downloads += 1));
  await cleanUp(page, 'gallery-archive-purge');
  await question(page).getByRole('button', { name: 'Keep them' }).click({ timeout: 30_000 });
  await expect(question(page)).toHaveCount(0);
  await expect(result(page)).toContainText('Nothing was removed.');
  expect(downloads).toBe(1);
  await page.waitForTimeout(7_000);
  await expectNothingRemoved(page);

  const archiveRequests: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/api/gallery/archive')) archiveRequests.push(request.url());
  });
  await page.reload();
  await expect(card(page, WHOLE)).toHaveCount(1, { timeout: 30_000 });
  await page.waitForTimeout(5_000);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(archiveRequests).toEqual([]);
  expect(downloads).toBe(1);
  await expectNothingRemoved(page);

  await cleanUp(page, 'gallery-finish-purge');
  await page
    .getByRole('alertdialog', { name: 'Download the ZIP again?' })
    .getByRole('button', { name: 'Skip download' })
    .click();
  await expect(result(page)).toContainText('(download skipped) then purged 1; 1 kept.');
  expect(downloads).toBe(1);
  await expectOnlyWholeRemoved(page, ids);
});

test('a download that breaks off partway removes nothing; Finish purge downloads it again', async ({
  page,
  baseURL,
}, testInfo) => {
  const { ids, harbour } = await openGallery(page, { padding: LARGE });

  const relay = await relayZip(page, baseURL!, 'drop');
  try {
    await cleanUp(page, 'gallery-archive-purge');
    await expect(result(page)).toContainText(STOPPED, { timeout: 60_000 });
    expect(relay.passed()).toBeGreaterThan(0);
    expect(relay.passed()).toBeLessThan(harbour[1]!.length);
    await expect(question(page)).toHaveCount(0);
    await page.waitForTimeout(7_000);
    await expectNothingRemoved(page);
  } finally {
    await relay.close();
  }

  // No download of it has finished, so “Skip download” downloads it all the same, and asks.
  const downloading = page.waitForEvent('download');
  await cleanUp(page, 'gallery-finish-purge');
  await page
    .getByRole('alertdialog', { name: 'Download the ZIP again?' })
    .getByRole('button', { name: 'Skip download' })
    .click();
  const zip = await savedZip(testInfo, await downloading);
  expect([...filesInZip(zip).values()].some(file => file.equals(harbour[1]!))).toBe(true);
  await question(page).getByRole('button', { name: 'Remove 1 take' }).click({ timeout: 30_000 });
  await expectOnlyWholeRemoved(page, ids);
});

/** The entry ids in the page's own database: what a reload finds. */
const storedIds = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const keys = db.transaction('galleryEntries').objectStore('galleryEntries').getAllKeys();
          keys.onerror = () => reject(keys.error);
          keys.onsuccess = () => {
            db.close();
            resolve(keys.result.map(String).sort());
          };
        };
      })
  );

// #697. This one keeps to the page's own storage: nothing of it is on the server.
test('Purge rest leaves a Cast’s mood board picture and the shots of a film that stays', async ({
  page,
}) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  const now = Date.now();
  const entry = (id: string, age: number, over: Record<string, unknown> = {}) => ({
    id: `e2e-uses-${id}`,
    promptId: `job-e2e-uses-${id}`,
    prompt: `e2e uses ${id}`,
    model: 'qwen-image-2512',
    tool: 'topics',
    comfyUrl: FAKE_COMFY_URL,
    status: 'completed',
    queuedAt: now - age,
    completedAt: now - age,
    images: [{ filename: `e2e-uses-${id}.png`, subfolder: '', type: 'output' }],
    ...over,
  });
  const shot = (id: string) => ({
    title: id,
    kind: 'still',
    url: `/api/gallery/media/e2e-uses-${id}?variant=original`,
    entryId: `e2e-uses-${id}`,
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      characters: {
        version: 1,
        characters: [
          {
            id: 'e2e-uses-cast',
            name: 'Uses Lead',
            version: 1,
            updatedAt: now,
            moodBoard: [{ id: 'pin', url: '/api/gallery/media/e2e-uses-mood?variant=original' }],
          },
        ],
        removedIds: [],
      },
    },
    { once: true }
  );
  await replaceGalleryIdb(page, [
    entry('loose', 0),
    entry('film', 1_000, {
      characterId: 'e2e-uses-cast',
      derivedKind: 'film',
      favorite: true,
      cutRecipe: { version: 1, shots: [shot('shot-a'), shot('shot-b')], titleCard: { title: 'F' } },
    }),
    entry('shot-a', 2_000),
    entry('shot-b', 3_000),
    entry('mood', 4_000),
  ]);
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);
  await expect(card(page, 'e2e uses loose')).toHaveCount(1, { timeout: 30_000 });

  await page.getByRole('tab', { name: 'Manage', exact: true }).click();
  await page.getByTestId('gallery-cleanup-menu').click();
  await page.getByTestId('gallery-purge-rest').click();
  await expect(
    page.getByRole('alertdialog', { name: 'Remove 1 entry without a new archive?' })
  ).toBeVisible();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(result(page)).toContainText(
    '4 kept (favorites, ratings, plates and renders in use)'
  );
  const kept = ['film', 'mood', 'shot-a', 'shot-b'].map(id => `e2e-uses-${id}`);
  await expect.poll(() => storedIds(page), { timeout: 15_000 }).toEqual(kept);
  await page.reload();
  await expect(card(page, 'e2e uses mood')).toHaveCount(1, { timeout: 30_000 });
  await expect(card(page, 'e2e uses loose')).toHaveCount(0);
  expect(await storedIds(page)).toEqual(kept);
});
