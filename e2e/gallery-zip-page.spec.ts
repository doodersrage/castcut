import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL, startFakeComfyUi } from './helpers/fake-comfyui';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiGet, apiPost, apiPut } from './helpers/read-retry';

/**
 * The Gallery's ZIP bundle is built in the page: it asks the server about each take before it
 * packs it (page-export-held.ts). Takes the server holds (withheld, or pending the adult check;
 * the page has no mark on them) and a take whose picture check hasn't run (a ComfyUI file the app
 * can't trace) stay out;
 * left-out.txt gives the counts. The second needs the picture check on (see
 * pictureCheckWordsOnly below); with the test server's default it is skipped.
 *
 * Uses the test server's real storage, as gallery-archive-purge.spec.ts does; this run's takes are
 * deleted at the end.
 */

/** A real picture of one colour, so each is told from the others by its bytes. */
function picture([r, g, b]: [number, number, number], size = 64): Buffer {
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
    files.set(name, zip.subarray(from, from + size));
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

const CLEAR = 'Harbour at dusk';
const HELD = 'Paper lanterns in the rain';
const PENDING = 'A lighthouse in fog';
const UNCHECKED = 'A tram at the end of the line';

let comfy: Awaited<ReturnType<typeof startFakeComfyUi>> | null = null;
let made: string[] = [];

test.beforeEach(() => {
  test.setTimeout(150_000);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.goto('/manifest.json');
  const deleted = (await readServer<string[]>(page, 'gallery-deleted-ids')) ?? [];
  await writeServer(page, 'gallery-deleted-ids', [...new Set([...deleted, ...made])]);
  made = [];
  await comfy?.close();
  comfy = null;
});

/**
 * The test server's picture check reads takes by their words only (playwright.config.ts
 * CASTCUT_E2E_PICTURE_CHECK_WORDS_ONLY): a wordless picture no one can be traced to clears at
 * once, so nothing waits for it. Run with CASTCUT_E2E_PICTURE_CHECK_WORDS_ONLY=0 to see one wait.
 */
async function pictureCheckWordsOnly(page: Page): Promise<boolean> {
  const response = await apiGet(page.request, '/api/adult-classify', { headers: e2eApiHeaders() });
  expect(response.ok(), 'the picture check’s state').toBe(true);
  return ((await response.json()) as { wordsOnly?: boolean }).wordsOnly === true;
}

/**
 * A clear take, a take the server holds that the page has no mark on, and (`unchecked`) a take
 * whose picture no one can be traced to; all selected and exported as the page's ZIP bundle.
 */
async function exportPageZip(page: Page, testInfo: TestInfo, { unchecked }: { unchecked: boolean }) {
  const run = randomUUID().slice(0, 8);
  const ids = {
    clear: `e2e-pagezip-clear-${run}`,
    held: `e2e-pagezip-held-${run}`,
    unchecked: `e2e-pagezip-unchecked-${run}`,
    other: `e2e-pagezip-other-${run}`,
    pending: `e2e-pagezip-pending-${run}`,
    pendingOther: `e2e-pagezip-pending-other-${run}`,
  };
  const bytes = {
    clear: picture([38, 70, 120]),
    held: picture([170, 40, 52]),
    unchecked: picture([90, 160, 80]),
    pending: picture([200, 190, 60]),
  };
  const files: Record<string, Buffer | null> = {};
  comfy = await startFakeComfyUi({ port: Number(new URL(FAKE_COMFY_URL).port), renderMs: 0, files });
  await ensureAuthenticated(page);
  const clearFile = await render(page);
  const heldFile = await render(page);
  const pendingFile = await render(page);
  files[clearFile] = bytes.clear;
  files[heldFile] = bytes.held;
  files[pendingFile] = bytes.pending;
  // Put in ComfyUI's output by something other than the app: no one can be traced to it, so it
  // waits for its picture check before it may leave.
  const uncheckedFile = `e2e_untraced_${run}_00001_.png`;
  files[uncheckedFile] = bytes.unchecked;

  const now = Date.now();
  const take = (id: string, prompt: string, file: string, age: number, extra: object = {}) => ({
    id,
    promptId: `job-${id}`,
    prompt,
    model: 'qwen-image-2512',
    tool: 'topics',
    comfyUrl: FAKE_COMFY_URL,
    status: 'completed',
    queuedAt: now - age,
    completedAt: now - age,
    images: [{ filename: file, subfolder: '', type: 'output' }],
    ...extra,
  });
  made = [
    ids.clear,
    ids.held,
    ids.other,
    ids.pending,
    ids.pendingOther,
    ...(unchecked ? [ids.unchecked] : []),
  ];
  const serverOnly = [ids.other, ids.pendingOther];
  await writeServer(page, 'comfy-gallery', [
    take(ids.clear, CLEAR, clearFile, 0),
    // Unmarked here, but its picture is also another take's, which the adult check withheld; the
    // page never gets that one, so only the server's answer can keep this picture out.
    take(ids.held, HELD, heldFile, 1_000),
    take(ids.other, 'The same picture, kept back', heldFile, 3_000, {
      adultCheck: { state: 'withheld', at: now },
    }),
    // The same, with the other take still pending its adult check.
    take(ids.pending, PENDING, pendingFile, 1_500),
    take(ids.pendingOther, 'The same picture, still being checked', pendingFile, 3_500, {
      adultCheck: { state: 'pending', at: now },
    }),
    ...(unchecked ? [take(ids.unchecked, UNCHECKED, uncheckedFile, 2_000)] : []),
  ]);
  await page.route(/\/api\/storage\?.*namespace=comfy-gallery/, async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    const takes = (await readServer<StoredTake[]>(page, 'comfy-gallery')) ?? [];
    const mine = takes.filter(({ id }) => made.includes(id) && !serverOnly.includes(id));
    return route.fulfill({ json: { data: mine } });
  });
  await page.evaluate(() => window.localStorage.setItem('castcut-e2e-startup-sync', '1'));
  const pulled = page.waitForResponse(
    response =>
      response.request().method() === 'PUT' && response.url().includes('namespace=settings-cache'),
    { timeout: 45_000 }
  );
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);
  await pulled;
  const card = (prompt: string) => page.getByRole('article').filter({ hasText: prompt });
  await expect(card(CLEAR)).toHaveCount(1, { timeout: 30_000 });
  await expect(card(HELD), 'the take the page has no mark on').toHaveCount(1);
  await expect(card(PENDING), 'the other take the page has no mark on').toHaveCount(1);
  if (unchecked) {
    await expect(card(UNCHECKED), 'the take whose picture check has not run').toHaveCount(1);
  }
  // The server holds both pictures.
  const held = await apiPost(page.request, '/api/adult-check/held', {
    headers: { ...e2eApiHeaders(), 'Content-Type': 'application/json' },
    data: {
      urls: [heldFile, pendingFile].map(
        file => `/api/comfyui/view?filename=${file}&subfolder=&type=output`
      ),
    },
  });
  expect(((await held.json()) as { held: unknown[] }).held).toHaveLength(2);

  const asked: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/api/adult-check/held')) asked.push(request.postData() ?? '');
  });
  await page.getByRole('tab', { name: 'Manage', exact: true }).click();
  await dismissBlockingOverlays(page);
  const selectVisible = page.getByRole('button', { name: /^Select visible/ });
  await expect(selectVisible).toHaveText(`Select visible (${unchecked ? 4 : 3})`);
  await selectVisible.click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const downloading = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'ZIP bundle', exact: true }).click();
  const download = await downloading;
  const path = testInfo.outputPath('page.zip');
  await download.saveAs(path);
  const zip = filesInZip(readFileSync(path));

  // Only the clear take is in it, with its picture.
  const pictures = [...zip.entries()].filter(
    ([name]) => !name.endsWith('.json') && !name.endsWith('.txt')
  );
  expect(pictures).toHaveLength(1);
  expect(pictures[0]![1].equals(bytes.clear), 'the clear take’s own picture').toBe(true);
  for (const [name, data] of zip) {
    expect(data.equals(bytes.held), `${name} is not the held picture`).toBe(false);
    expect(data.equals(bytes.pending), `${name} is not the pending picture`).toBe(false);
    expect(data.equals(bytes.unchecked), `${name} is not the unchecked picture`).toBe(false);
  }
  await expect(page.getByTestId('gallery-requeue-status')).toContainText(
    'ZIP export prepared for 1 entries (1 image).'
  );
  expect(asked.length, 'the page asked the server first').toBeGreaterThan(0);
  return { note: zip.get('left-out.txt')?.toString('utf8') ?? '' };
}

const WITHHELD_NOTE = "2 withheld pictures left out — the adult check hasn't passed them.";

test('the page-built ZIP leaves out a held and a pending take the server holds, and left-out.txt counts them', async ({
  page,
}, testInfo) => {
  const { note } = await exportPageZip(page, testInfo, { unchecked: false });
  expect(note).toContain(WITHHELD_NOTE);
  expect(note).not.toContain('waiting');
  await expect(page.getByTestId('gallery-requeue-status')).toContainText(WITHHELD_NOTE);
});

test('the page-built ZIP also leaves out a take whose picture check has not run, and counts both', async ({
  page,
}, testInfo) => {
  await ensureAuthenticated(page);
  test.skip(
    await pictureCheckWordsOnly(page),
    'this test server reads takes by their words only: run with CASTCUT_E2E_PICTURE_CHECK_WORDS_ONLY=0'
  );
  const { note } = await exportPageZip(page, testInfo, { unchecked: true });
  expect(note).toContain(WITHHELD_NOTE);
  expect(note).toContain('1 take left out — still waiting for the picture check');
  await expect(page.getByTestId('gallery-requeue-status')).toContainText(WITHHELD_NOTE);
  await expect(page.getByTestId('gallery-requeue-status')).toContainText('1 take left out');
});
