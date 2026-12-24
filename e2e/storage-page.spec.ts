import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated, e2eApiHeaders } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Settings → Storage (App-wide item 3). Runs with sign-in off (the full suite) and on
 * (test:e2e:signin). The page never scans on load; Scan runs a server job; a size that can't be
 * read says "couldn't read", never 0 B; a user sees only their own files; the whole install is the
 * admin's. Clear caches (option B) shows the sizes first, clears after a confirm as a server job,
 * touches nothing outside the listed caches, and is refused to a user. And the low-space warning
 * before a run warns, never blocks.
 */

const signIn = process.env.PROMPT_AUTH_ENABLED === 'true';
const MB = 1_000_000;

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

/** The test server's data folder (e2e/helpers/data-dir.ts), where the spec puts sized files. */
function dataDir(): string {
  const dir = process.env.PROMPT_E2E_DATA_DIR?.trim();
  if (!dir) throw new Error('PROMPT_E2E_DATA_DIR is not set: run against the config’s own server');
  return dir;
}

function put(relative: string, bytes: number) {
  const at = path.join(dataDir(), relative);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, Buffer.alloc(bytes));
}

async function myAccountId(page: Page): Promise<string | null> {
  const response = await page.request.get('/api/auth/session');
  const body = (await response.json()) as { user?: { id?: string } | null };
  return body.user?.id ?? null;
}

/** A Gallery copy of `bytes` in an account's own folder (sign-in off: _global). */
function putCopy(account: string | null, bytes: number): string {
  const id = randomUUID();
  put(path.join('gallery-media', account || '_global', id, 'original'), bytes);
  return id;
}

async function openStorage(page: Page) {
  await gotoStable(page, '/settings?tab=storage');
  await dismissBlockingOverlays(page);
  const panel = page.getByTestId('settings-storage');
  await expect(panel).toBeVisible({ timeout: 45_000 });
  return panel;
}

/** Scan with the keyboard and wait for the job to finish. */
async function scanByKeyboard(page: Page) {
  const scan = page.getByTestId('storage-scan');
  await expect(scan).toBeEnabled({ timeout: 30_000 });
  await scan.focus();
  await expect(scan).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('storage-scan-status')).toContainText(/Last scan:/, {
    timeout: 90_000,
  });
}

test('Storage: no scan on load, Scan by keyboard, sizes by kind and “not yet matched”', async ({
  page,
}) => {
  test.setTimeout(180_000);
  // Nothing scanned yet: an empty state, and loading the page asks for the last scan only.
  const posts: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/api/storage/usage') && request.method() === 'POST')
      posts.push(request.url());
  });
  await page.route('**/api/storage/usage', route =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { job: null, usage: null } })
      : route.fallback()
  );
  const panel = await openStorage(page);
  await expect(panel.getByText('No scan yet')).toBeVisible();
  await expect(page.getByTestId('storage-scan-status')).toContainText('Not scanned yet');
  expect(posts, 'opening the page never starts a scan').toHaveLength(0);
  await page.unroute('**/api/storage/usage');

  // Files of this account no film or Cast member names, and a cache file.
  const me = signIn ? await myAccountId(page) : null;
  if (signIn) expect(me).toBeTruthy();
  putCopy(me, 3 * MB);
  put(path.join('film-cache', `piece-${Date.now()}.mp4`), 2 * MB);

  await scanByKeyboard(page);
  expect(posts.length).toBe(1);
  // "Not yet matched": shown with its size, never dropped.
  await expect(page.getByTestId('storage-not-matched-copies')).toContainText(/\d+ MB/);
  await expect(page.getByTestId('storage-mine-copies')).not.toContainText('couldn’t read');
  // ComfyUI's folder: read from this server's disk, or "couldn't read" — never 0 B.
  const how = (await page.getByTestId('storage-comfy-how').textContent()) ?? '';
  if (/Couldn’t read/.test(how)) {
    await expect(page.getByTestId('storage-mine-comfy')).toContainText('couldn’t read');
    await expect(page.getByTestId('storage-not-matched-comfy')).toContainText('couldn’t read');
  }
  // Sizes only: no pictures, no file links, nothing that deletes.
  await expect(panel.locator('img')).toHaveCount(0);
  await expect(panel.locator('a[href*="/api/"]')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /delete|remove|clean/i })).toHaveCount(0);
  // The whole install: sign-in off's local user and the admin (the e2e account is the admin).
  await expect(page.getByTestId('storage-install')).toBeVisible();
  await expect(page.getByTestId('storage-kind-film-cache')).toContainText(/MB/);
  await expect(page.getByTestId('storage-disk-data')).toContainText(/free on/i);
  await expect(page.getByTestId('storage-untraced')).toBeVisible();
});

test('Storage: loading and error states, retried by keyboard', async ({ page }) => {
  let fail = true;
  await page.route('**/api/storage/usage', async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    if (fail) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      return route.fulfill({ status: 500, json: { error: 'disk on fire' } });
    }
    return route.fallback();
  });
  await gotoStable(page, '/settings?tab=storage');
  await dismissBlockingOverlays(page);
  // While the answer is on its way: the loading state, and Scan waits.
  await expect(page.getByLabel('Loading storage')).toBeVisible({ timeout: 45_000 });
  const error = page.getByRole('alert').filter({ hasText: 'Couldn’t load the sizes' });
  await expect(error).toBeVisible({ timeout: 30_000 });
  await expect(error).toContainText('disk on fire');
  fail = false;
  const retry = error.getByRole('button', { name: 'Try again' });
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(error).toHaveCount(0, { timeout: 30_000 });
});

test('Storage on a phone: scans and fits the screen', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    storageState: test.info().project.use.storageState as string | undefined,
    extraHTTPHeaders: e2eApiHeaders(),
  });
  const page = await context.newPage();
  try {
    await isolateServerStorage(page);
    await ensureAuthenticated(page);
    await openStorage(page);
    await scanByKeyboard(page);
    await expect(page.getByTestId('storage-mine')).toBeVisible();
    // The page itself doesn't scroll sideways (the tables scroll in their own box).
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  } finally {
    await context.close();
  }
});

test('Storage: another account sees only its own files, never the whole install', async ({
  page,
  playwright,
}) => {
  test.skip(!signIn, 'accounts only exist with sign-in on (test:e2e:signin)');
  test.setTimeout(180_000);
  const baseURL = test.info().project.use.baseURL!;
  // A throwaway account on the test server only: its sign-in is made up here, per run.
  const password = randomBytes(18).toString('base64url');
  const created = await page.request.post('/api/auth/users', {
    data: { username: `storage${Date.now().toString(36)}`, password, role: 'user', enabled: true },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { user } = (await created.json()) as { user: { id: string; username: string } };
  const me = await myAccountId(page);
  // The admin's copy and the second account's, of sizes that tell them apart.
  putCopy(me, 7_777_777);
  putCopy(user.id, 1_234_567);

  const second = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {},
  });
  try {
    const login = await second.post('/api/auth/login', {
      data: { username: user.username, password },
      headers: { origin: baseURL },
    });
    expect(login.ok(), await login.text()).toBe(true);
    const asSecond = (method: 'get' | 'post', body?: unknown) =>
      second[method]('/api/storage/usage', {
        headers: { origin: baseURL },
        ...(body ? { data: body } : {}),
      });
    // The proxy's account list is re-read every few seconds: wait for the new account.
    await expect.poll(async () => (await asSecond('get')).status(), { timeout: 30_000 }).toBe(200);
    // A body naming another account or folder changes nothing: the server reads the session.
    const started = await asSecond('post', { action: 'scan', owner: me, userId: me, path: '/' });
    expect(started.ok(), await started.text()).toBe(true);
    await expect
      .poll(
        async () => ((await (await asSecond('get')).json()) as { job?: { status?: string } }).job?.status,
        { timeout: 90_000 }
      )
      .toBe('done');
    const theirs = (await (await asSecond('get')).json()) as {
      usage: { mine: { total: { copies: { bytes: number } } }; install?: unknown; comfy: { root?: string } };
    };
    expect(theirs.usage.install, 'no whole-install figures for a user').toBeUndefined();
    expect(theirs.usage.comfy.root).toBeUndefined();
    expect(theirs.usage.mine.total.copies.bytes).toBe(1_234_567);
    expect(JSON.stringify(theirs)).not.toContain('7777777');
    // Their low-space check says whether it is low, never the free space itself.
    const space = await second.post('/api/storage/space-check', {
      headers: { origin: baseURL },
      data: { estimateBytes: 1e9, purpose: 'run' },
    });
    const checks = ((await space.json()) as { checks: Array<{ freeBytes: number | null }> }).checks;
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.every(check => check.freeBytes === null)).toBe(true);
    // Clearing the install's caches: refused for a user, whatever the body says; nothing goes.
    const piece = path.join('film-cache', `${'e'.repeat(63)}1.mp4`);
    put(piece, 1_000);
    const clearAsSecond = (body: unknown) =>
      second.post('/api/storage/clear', { headers: { origin: baseURL }, data: body });
    expect((await clearAsSecond({ action: 'preview' })).status()).toBe(403);
    const refused = await clearAsSecond({ action: 'clear', caches: ['film-cache'], admin: true });
    expect(refused.status()).toBe(403);
    const clearState = (await (
      await second.get('/api/storage/clear', { headers: { origin: baseURL } })
    ).json()) as { canClear: boolean; job: unknown };
    expect(clearState).toEqual({ canClear: false, job: null });
    expect(fs.existsSync(path.join(dataDir(), piece))).toBe(true);
    // The admin sees the whole install, and their own copy.
    const admin = (await (await page.request.get('/api/storage/usage')).json()) as {
      usage: { mine: { total: { copies: { bytes: number } } }; install?: { untraced: unknown } };
    };
    expect(admin.usage.install?.untraced).toBeTruthy();
    expect(admin.usage.mine.total.copies.bytes).toBeGreaterThanOrEqual(7_777_777);
    expect(JSON.stringify(admin.usage.mine)).not.toContain('1234567');
  } finally {
    await second.dispose();
  }
});

test('Clear caches: the operator token alone is refused (admin only)', async ({ playwright }) => {
  const token = process.env.PROMPT_API_TOKEN?.trim();
  test.skip(
    !signIn || !token,
    'the token is its own requester only with sign-in on and PROMPT_API_TOKEN set (CI token lane)'
  );
  const baseURL = test.info().project.use.baseURL!;
  // No session: the token and nothing else.
  const operator = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { Authorization: `Bearer ${token}` },
  });
  try {
    const piece = path.join('film-cache', `${'d'.repeat(63)}2.mp4`);
    put(piece, 1_000);
    const clearAsOperator = (body: unknown) =>
      operator.post('/api/storage/clear', { headers: { origin: baseURL }, data: body });
    // The token still reads the page (it is a requester), but may not clear.
    expect((await operator.get('/api/storage/usage', { headers: { origin: baseURL } })).status()).toBe(200);
    expect((await clearAsOperator({ action: 'preview' })).status()).toBe(403);
    const refused = await clearAsOperator({ action: 'clear', caches: ['film-cache'], admin: true });
    expect(refused.status()).toBe(403);
    const state = (await (
      await operator.get('/api/storage/clear', { headers: { origin: baseURL } })
    ).json()) as { canClear: boolean; job: unknown };
    expect(state).toEqual({ canClear: false, job: null });
    expect(fs.existsSync(path.join(dataDir(), piece))).toBe(true);
  } finally {
    await operator.dispose();
  }
});

/* ------------------------------------ Clear caches ------------------------------------ */

const DAY = 24 * 60 * 60 * 1000;

/** Every file under the data folder (relative paths). */
function filesUnder(dir: string, rel = ''): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const key = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...filesUnder(path.join(dir, entry.name), key));
    else out.push(key);
  }
  return out;
}

/** A folder in the data folder and everything in it, last changed `ms` ago. */
function backdate(relative: string, ms: number) {
  const when = new Date(Date.now() - ms);
  const walk = (at: string) => {
    if (fs.statSync(at).isDirectory()) for (const name of fs.readdirSync(at)) walk(path.join(at, name));
    fs.utimesSync(at, when, when);
  };
  walk(path.join(dataDir(), relative));
}

/**
 * The confirm's request, kept to the data folder's caches: the OS temp folder on a developer's
 * machine is shared with their own app, so a local run never clears it (unit tests cover it).
 */
async function keepClearInDataFolder(page: Page) {
  await page.route('**/api/storage/clear', async route => {
    const request = route.request();
    const body = request.method() === 'POST' ? (request.postDataJSON() as Record<string, unknown>) : null;
    if (body?.action !== 'clear' || !Array.isArray(body.caches)) return route.fallback();
    return route.fallback({
      postData: JSON.stringify({
        ...body,
        caches: (body.caches as string[]).filter(id => id !== 'film-temp'),
      }),
    });
  });
}

/** Seed the caches and what must never go; returns the paths of each. */
function seedForClear(me: string | null) {
  const tag = randomBytes(4).toString('hex');
  const caches = {
    piece: path.join('film-cache', `${randomBytes(32).toString('hex')}.mp4`),
    thumb: path.join('comfy-view-cache', 'e2e', `${tag}.webp`),
    staleWork: path.join('film-work', `e2e-stale-${tag}`, 'shot-0.mp4'),
  };
  const keep = {
    freshWork: path.join('film-work', `e2e-fresh-${tag}`, 'shot-0.mp4'),
    copy: path.join('gallery-media', me || '_global', randomUUID(), 'original'),
    film: path.join('film-output', `e2e-${tag}.mp4`),
    cutRender: path.join('cut-renders', `e2e-${tag}.mp4`),
    input: path.join('comfy-inputs', `e2e-${tag}.png`),
    backup: path.join('backups', `e2e-${tag}.zip`),
    exportFile: path.join('users', 'e2e', 'exports', `${tag}.json`),
    lora: path.join('lora-output', `e2e-${tag}.safetensors`),
    notAPiece: path.join('film-cache', `notes-${tag}.txt`),
  };
  put(caches.piece, 3 * MB);
  put(caches.thumb, 1 * MB);
  put(caches.staleWork, 2 * MB);
  backdate(path.dirname(caches.staleWork), 3 * DAY);
  for (const relative of Object.values(keep)) put(relative, 1000);
  // Everything else made long ago, as a real install's would be.
  for (const relative of Object.values(keep)) {
    if (relative !== keep.freshWork) backdate(relative, 30 * DAY);
  }
  return { caches, keep };
}

/** Open Clear caches by keyboard, check the sizes, confirm by keyboard, wait for the result. */
async function clearByKeyboard(page: Page, seeded: ReturnType<typeof seedForClear>) {
  const before = filesUnder(dataDir());
  const open = page.getByTestId('storage-clear-open');
  await expect(open).toBeEnabled({ timeout: 30_000 });
  await open.focus();
  await page.keyboard.press('Enter');
  const preview = page.getByTestId('storage-clear-preview');
  await expect(preview).toBeVisible({ timeout: 30_000 });
  // The sizes first: the piece cache's 3 MB, the stale work folder's 2 MB, what stays and why.
  await expect(page.getByTestId('storage-clear-size-film-cache')).toContainText(/\d+(\.\d+)? MB/);
  await expect(page.getByTestId('storage-clear-size-film-work')).toContainText(/\d+(\.\d+)? MB/);
  await expect(page.getByTestId('storage-clear-preview-film-work')).toContainText(
    'changed in the last day'
  );
  await expect(page.getByTestId('storage-clear-total')).toContainText(/frees about/);
  // Showing the sizes removed nothing.
  for (const relative of Object.values(seeded.caches)) {
    expect(fs.existsSync(path.join(dataDir(), relative)), relative).toBe(true);
  }
  const confirm = page.getByTestId('storage-clear-confirm');
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Enter');
  const result = page.getByTestId('storage-clear-result');
  await expect(result).toBeVisible({ timeout: 90_000 });
  await expect(result).toContainText(/Cleared: .* freed/);
  await expect(page.getByTestId('storage-clear-result-film-cache')).toContainText(/\d+ removed/);

  // The caches' items went…
  for (const relative of Object.values(seeded.caches)) {
    expect(fs.existsSync(path.join(dataDir(), relative)), `${relative} cleared`).toBe(false);
  }
  // …and nothing outside them: every file that was there, bar the caches', still is.
  const cleared = (file: string) =>
    /^film-cache\/[0-9a-f]{64}\.(mp4|mov)$/.test(file) ||
    file.startsWith('comfy-view-cache/') ||
    file.startsWith(path.dirname(seeded.caches.staleWork).split(path.sep).join('/') + '/');
  const after = new Set(filesUnder(dataDir()));
  const gone = before.filter(file => !after.has(file) && !cleared(file));
  expect(gone, 'nothing outside the listed caches is removed').toEqual([]);
  for (const relative of Object.values(seeded.keep)) {
    expect(fs.existsSync(path.join(dataDir(), relative)), `${relative} stays`).toBe(true);
  }
}

test('Clear caches: the sizes first, then confirm, then the result — nothing else touched', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await keepClearInDataFolder(page);
  const me = signIn ? await myAccountId(page) : null;
  const seeded = seedForClear(me);
  const panel = await openStorage(page);
  await expect(panel.getByTestId('storage-clear')).toBeVisible();
  // The other clean-ups stay where they are, linked from here.
  const elsewhere = page.getByTestId('storage-clear-elsewhere');
  await expect(elsewhere.getByRole('link', { name: 'Data → Gallery disk space' })).toHaveAttribute(
    'href',
    '/settings?tab=data'
  );
  await expect(elsewhere.getByRole('link', { name: 'ComfyUI → Input folder' })).toBeVisible();

  // Cancel shows the sizes and removes nothing.
  await page.getByTestId('storage-clear-open').click();
  await expect(page.getByTestId('storage-clear-preview')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('storage-clear-cancel').click();
  await expect(page.getByTestId('storage-clear-preview')).toHaveCount(0);
  expect(fs.existsSync(path.join(dataDir(), seeded.caches.piece))).toBe(true);

  await clearByKeyboard(page, seeded);
});

test('Clear caches on a phone: preview, confirm, result, and it fits the screen', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    storageState: test.info().project.use.storageState as string | undefined,
    extraHTTPHeaders: e2eApiHeaders(),
  });
  const page = await context.newPage();
  try {
    await isolateServerStorage(page);
    await ensureAuthenticated(page);
    await keepClearInDataFolder(page);
    const me = signIn ? await myAccountId(page) : null;
    const seeded = seedForClear(me);
    await openStorage(page);
    await page.getByTestId('storage-clear').scrollIntoViewIfNeeded();
    await clearByKeyboard(page, seeded);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  } finally {
    await context.close();
  }
});

test('low space before a run: warns with the numbers, Start stays', async ({ page }) => {
  test.setTimeout(120_000);
  const CAST = 'e2e-low-space';
  // Free space as the e2e build is told (honoured only in a Playwright build): 5 GB.
  await page.route('**/api/storage/space-check', route =>
    route.continue({
      headers: { ...route.request().headers(), 'x-castcut-e2e-free-bytes': String(5e9) },
    })
  );
  const scene = (id: string, at: number) => ({
    id,
    castId: CAST,
    name: `Shot ${id}`,
    slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
    dayMood: 'everyday',
    takes: [],
    createdAt: at,
    updatedAt: at,
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [
          {
            id: CAST,
            name: 'Low Space',
            version: 1,
            updatedAt: Date.now(),
            descriptor: 'a woman in her thirties with short dark hair',
            traits: { sex: 'woman' },
            ipAdapter: { imageFilename: 'e2e-low-space.png', imageUrl: '/icon.svg' },
          },
        ],
        removedIds: [],
      },
      tools: {
        scene: {
          scenes: [scene('ls-1', 1), scene('ls-2', 2)],
          activeSceneId: 'ls-1',
          stillsCharacterId: CAST,
          run: {
            id: 'run-low-space',
            castId: CAST,
            label: 'Low space run',
            items: [
              { sceneId: 'ls-1', include: true },
              { sceneId: 'ls-2', include: true },
            ],
            maxTakes: 8,
            maxMinutes: 60,
            skipKept: true,
            onServer: true,
            state: 'prepared',
            position: 0,
            log: [],
            createdAt: 1,
            updatedAt: 1,
          },
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-run-state')).toContainText('Ready · 0 of 2 done', {
    timeout: 60_000,
  });
  const warning = page.getByTestId('low-space-warning-data');
  await expect(warning).toBeVisible({ timeout: 30_000 });
  // The numbers it is based on: the free space (this account sees it: sign-in off, or the admin),
  // the run's estimate, the line it warns below — and that it can still go ahead.
  await expect(warning).toContainText('5.0 GB free');
  await expect(warning).toContainText(/This run needs about \d+ MB/);
  await expect(warning).toContainText('under 10.0 GB');
  await expect(warning).toContainText('can still go ahead');
  await expect(page.getByTestId('scene-run-start')).toBeEnabled();
});

// #642. The store refuses on command; nothing is filled.
test('a save the browser refuses shows one notice, with Retry and Export backup', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args) {
      if ((window as unknown as { refuseSaves?: boolean }).refuseSaves) {
        throw new DOMException('refused by the test', 'QuotaExceededError');
      }
      return put.apply(this, args);
    };
  });
  const refuse = (on: boolean) =>
    page.evaluate(value => {
      (window as unknown as { refuseSaves?: boolean }).refuseSaves = value;
    }, on);
  await gotoStable(page, '/settings?tab=data');
  await dismissBlockingOverlays(page);
  const toggle = page.getByTestId('settings-gallery-backups');
  await expect(toggle).toBeVisible({ timeout: 45_000 });
  const notice = page.getByTestId('tray-notice').filter({ hasText: 'couldn’t save' });
  await expect(notice).toHaveCount(0);

  await refuse(true);
  await expect(async () => {
    await toggle.click();
    await expect(notice).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await toggle.click();
  await page.waitForTimeout(1_000);
  await expect(notice).toHaveCount(1);

  const download = page.waitForEvent('download');
  await notice.getByRole('button', { name: 'Export backup' }).click();
  expect((await download).suggestedFilename()).toMatch(/backup/);
  await expect(notice).toBeVisible();

  await notice.getByRole('button', { name: 'Retry' }).click();
  const still = page.getByTestId('tray-notice').filter({ hasText: 'Still not saved' });
  await expect(still).toBeVisible();
  await refuse(false);
  await still.getByRole('button', { name: 'Retry' }).click();
  await expect(still).toHaveCount(0);
  await expect(notice).toHaveCount(0);
});

// #771. A stand-in proxy refuses the save with a long text in it; taking the text out makes the
// next save 20 KB smaller, so it doesn't wait out the refusal and goes through.
test('a save a proxy refuses as too big says so, and the notice goes once one gets through', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const long = 'x'.repeat(20_000);
  let refused = 0;
  await page.route(/\/api\/storage$/, route => {
    const request = route.request();
    if (request.method() === 'POST' && request.postData()?.includes(long)) {
      refused += 1;
      return route.fulfill({ status: 413, body: 'Request Entity Too Large' });
    }
    return route.fallback();
  });
  // Nothing is pushed before the startup sync, which e2e builds leave off (AutoStorageSyncInit).
  await page.evaluate(() => window.localStorage.setItem('castcut-e2e-startup-sync', '1'));
  const pulled = page.waitForResponse(
    response =>
      response.request().method() === 'PUT' && response.url().includes('namespace=settings-cache'),
    { timeout: 45_000 }
  );
  await gotoStable(page, '/settings?tab=data');
  await dismissBlockingOverlays(page);
  await pulled;
  const text = page.getByPlaceholder('e.g. athletic woman, mid-20s, short copper hair, green eyes');
  const showText = () =>
    expect(async () => {
      if (!(await text.isVisible())) {
        await page
          .getByText(/^Gallery preview, reliability, the active character descriptor/)
          .click({ timeout: 5_000 });
      }
      await expect(text).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 45_000 });
  await showText();
  const notice = page.getByTestId('tray-notice').filter({ hasText: 'A proxy in front of the server' });
  await expect(notice).toHaveCount(0);

  await text.fill(long);
  await expect(notice).toBeVisible({ timeout: 45_000 });
  expect(refused).toBe(1);
  const download = page.waitForEvent('download');
  await notice.getByRole('button', { name: 'Export backup' }).click();
  expect((await download).suggestedFilename()).toMatch(/backup/);
  await expect(notice).toBeVisible();

  // The notice's path opens the section from another Settings tab, and the line there says it too.
  await notice.getByTestId('note-link-server-storage').click();
  await expect(page.locator('#settings-server-storage')).toBeInViewport({ timeout: 30_000 });
  await expect(page.getByTestId('sync-status-line')).toContainText('A proxy in front of the server');
  await page
    .getByRole('navigation', { name: /Settings sections/i })
    .locator('button.ui-settings-tab')
    .filter({ hasText: /^Data/ })
    .click();
  await showText();

  await text.fill('');
  await expect(notice).toHaveCount(0, { timeout: 45_000 });
  expect(refused, 'the refused save is not sent again').toBe(1);
});
