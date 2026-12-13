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
 * Settings → Storage (App-wide item 3, option A): read only, sizes only. Runs with sign-in off
 * (the full suite) and on (test:e2e:signin). The page never scans on load; Scan runs a server job;
 * a size that can't be read says "couldn't read", never 0 B; a user sees only their own files; the
 * whole install is the admin's. And the low-space warning before a run warns, never blocks.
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
