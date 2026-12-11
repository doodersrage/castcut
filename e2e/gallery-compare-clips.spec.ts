import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { ensureStudioWorkspace } from './helpers/gallery';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Gallery item 6 (2026-12-10): two takes of one Shot, a 1 s clip and a 2 s clip, compared in
 * sync — one scrub bar, frame steps, a loop range, one clip heard at a time, the length rule —
 * and Keep / Reject set from the compare view write the Shot's take marks (item 5's path).
 */

// VP9 (Playwright's Chromium has no H.264). 1 s at 12 fps, and 2 s at 16 fps with sound.
const SHORT_CLIP = readFileSync(join(__dirname, 'fixtures', 'clip-1s.webm'));
const LONG_CLIP = readFileSync(join(__dirname, 'fixtures', 'clip-2s-16fps.webm'));

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  // With byte ranges, as the real view route serves clips: without them Chromium can't seek.
  await page.route('**/api/comfyui/view**', async route => {
    const body = route.request().url().includes('long') ? LONG_CLIP : SHORT_CLIP;
    const range = /bytes=(\d+)-(\d*)/.exec((await route.request().headerValue('range')) ?? '');
    if (!range) {
      await route.fulfill({
        contentType: 'video/webm',
        headers: { 'accept-ranges': 'bytes' },
        body,
      });
      return;
    }
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
    await route.fulfill({
      status: 206,
      contentType: 'video/webm',
      headers: {
        'accept-ranges': 'bytes',
        'content-range': `bytes ${start}-${end}/${body.length}`,
      },
      body: body.subarray(start, end + 1),
    });
  });
});

const SHORT = 'e2e-compare-short';
const LONG = 'e2e-compare-long';
const scene = {
  id: 'e2e-compare-clips-scene',
  castId: 'e2e-compare-clips',
  name: 'Cafe',
  slot: { id: 'evening', label: 'Evening', location: 'cafe', line: 'Not here.' },
  dayMood: 'everyday',
  takes: [
    { id: SHORT, promptId: SHORT, imageUrl: '/icon.svg?t=1', at: 1 },
    { id: LONG, promptId: LONG, imageUrl: '/icon.svg?t=2', at: 2 },
  ],
  keptTakeId: SHORT,
  createdAt: 1,
  updatedAt: 1,
};
const now = Date.now();
const entryOf = (takeId: string, file: string, at: number) => ({
  id: `${takeId}-entry`,
  promptId: takeId,
  prompt: `e2e compare clips ${takeId}`,
  model: 'wan-2.2',
  tool: 'day',
  comfyUrl: FAKE_COMFY_URL,
  status: 'completed',
  queuedAt: at,
  completedAt: at,
  images: [{ filename: file, subfolder: '', type: 'output', format: 'video/webm' }],
});
const entries = [
  entryOf(SHORT, 'e2e-compare-short.webm', now - 1000),
  entryOf(LONG, 'e2e-compare-long.webm', now - 2000),
];

async function seed(page: Page): Promise<void> {
  await seedSettingsCacheOnNextLoad(
    page,
    { tools: { scene: { isolateSubject: false, scenes: [scene] } } },
    { once: true }
  );
  await page.addInitScript(items => {
    try {
      if (!window.sessionStorage.getItem('e2e-compare-clips-gallery')) {
        window.sessionStorage.setItem('e2e-compare-clips-gallery', '1');
        localStorage.setItem('comfyui-gallery-v1', JSON.stringify(items));
        // Both clips are takes of one Shot, so they stack (Gallery item 4); Flat shows each card.
        localStorage.setItem('gallery-stacks-v1', 'flat');
      }
    } catch {
      // ignore
    }
  }, entries);
}

type StoredScene = { keptTakeId?: string; takes?: Array<{ id: string; review?: string }> };

/** The stored Scene (tools.scene in IndexedDB: what syncs and what Shot reads). */
async function storedScene(page: Page): Promise<StoredScene | null> {
  const json = await page
    .evaluate(
      sceneId =>
        new Promise<string>(resolve => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => resolve('');
          request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('kv')) {
              db.close();
              resolve('');
              return;
            }
            const get = db
              .transaction('kv', 'readonly')
              .objectStore('kv')
              .get('comfy-prompt-tool-settings-tools-v1');
            get.onsuccess = () => {
              db.close();
              const scenes = (get.result?.value?.tools?.scene?.scenes ?? []) as Array<{
                id: string;
              }>;
              const found = scenes.find(item => item.id === sceneId);
              resolve(found ? JSON.stringify(found) : '');
            };
            get.onerror = () => {
              db.close();
              resolve('');
            };
          };
        }),
      scene.id
    )
    .catch(() => '');
  return json ? JSON.parse(json) : null;
}

const num = async (view: Locator, attribute: string) =>
  Number(await view.getAttribute(attribute));
const muted = (view: Locator, index: number) =>
  view.getByTestId(`clip-compare-video-${index}`).evaluate(video => (video as HTMLVideoElement).muted);

/** Sync, length rule, frame steps, loop and solo sound — the same on the desk and the phone. */
async function checkSyncedPlayback(page: Page, view: Locator): Promise<void> {
  await expect(view).toHaveAttribute('data-ready', 'true', { timeout: 20_000 });
  // Stop at the shortest (the default, shown as chosen): the 1 s clip sets the length.
  await expect(view.getByTestId('clip-compare-rule-shortest')).toHaveAttribute('aria-checked', 'true');
  expect(Math.abs((await num(view, 'data-length')) - 1)).toBeLessThan(0.05);

  // Play runs both clips together and stops at the end of the shortest.
  await view.getByTestId('clip-compare-play').click();
  await expect(view).toHaveAttribute('data-playing', 'true');
  await expect(view).toHaveAttribute('data-playing', 'false', { timeout: 5_000 });
  const length = await num(view, 'data-length');
  expect(await num(view, 'data-time')).toBeCloseTo(length, 3);
  // The longer clip holds the same moment (1 s in), not its own end.
  const longAt = await view
    .getByTestId('clip-compare-video-1')
    .evaluate(video => (video as HTMLVideoElement).currentTime);
  expect(Math.abs(longAt - length)).toBeLessThan(0.15);

  // Frame steps: back from the end lands on the last frame, then the one before; on again.
  await view.getByTestId('clip-compare-frame-back').click();
  const lastFrame = await num(view, 'data-time');
  expect(lastFrame).toBeLessThan(length);
  expect(lastFrame).toBeGreaterThan(length - 0.1);
  await view.getByTestId('clip-compare-frame-back').click();
  const before = await num(view, 'data-time');
  expect(before).toBeLessThan(lastFrame);
  await view.getByTestId('clip-compare-frame-forward').click();
  expect(await num(view, 'data-time')).toBeCloseTo(lastFrame, 3);
  // Paused on a frame, both clips are on it.
  const [a, b] = await view
    .locator('video')
    .evaluateAll(videos => videos.map(video => (video as HTMLVideoElement).currentTime));
  expect(Math.abs((a ?? 0) - lastFrame)).toBeLessThan(0.02);
  expect(Math.abs((b ?? 0) - lastFrame)).toBeLessThan(0.02);

  // A loop range: in at 0.25 s, out at 0.75 s; playing stays inside it.
  await view.getByTestId('clip-compare-scrub').fill('0.25');
  await view.getByTestId('clip-compare-loop-in').click();
  await view.getByTestId('clip-compare-scrub').fill('0.75');
  await view.getByTestId('clip-compare-loop-out').click();
  await expect(view.getByTestId('clip-compare-loop')).toBeVisible();
  await view.getByTestId('clip-compare-play').click();
  await page.waitForTimeout(1_200);
  await expect(view).toHaveAttribute('data-playing', 'true');
  const inLoop = await num(view, 'data-time');
  expect(inLoop).toBeGreaterThanOrEqual(0.25 - 0.01);
  expect(inLoop).toBeLessThanOrEqual(0.75 + 0.01);
  await view.getByTestId('clip-compare-play').click();
  await expect(view).toHaveAttribute('data-playing', 'false');
  await view.getByTestId('clip-compare-loop-clear').click();
  await expect(view.getByTestId('clip-compare-loop')).toHaveCount(0);

  // Solo sound: one clip heard at a time.
  expect(await muted(view, 0)).toBe(true);
  expect(await muted(view, 1)).toBe(true);
  await view.getByTestId('clip-compare-sound-1').click();
  expect(await muted(view, 1)).toBe(false);
  expect(await muted(view, 0)).toBe(true);
  await view.getByTestId('clip-compare-sound-0').click();
  expect(await muted(view, 0)).toBe(false);
  expect(await muted(view, 1)).toBe(true);
  await view.getByTestId('clip-compare-sound-0').click();
  expect(await muted(view, 0)).toBe(true);

  // Loop the shorter ones: the 2 s clip sets the length.
  await view.getByTestId('clip-compare-rule-loop').click();
  await expect(view.getByTestId('clip-compare-rule-loop')).toHaveAttribute('aria-checked', 'true');
  expect(Math.abs((await num(view, 'data-length')) - 2)).toBeLessThan(0.05);
}

/** Reject then Keep the 2 s take from the compare view: its Shot's marks change. */
async function checkTakeMarks(page: Page, view: Locator): Promise<void> {
  const longTake = view.locator(`[data-entry-id="${LONG}-entry"]`);
  // The kept take offers no Reject.
  const shortTake = view.locator(`[data-entry-id="${SHORT}-entry"]`);
  await expect(shortTake.getByTestId('gallery-card-take-kept')).toBeVisible({ timeout: 20_000 });
  await expect(shortTake.getByTestId('gallery-card-take-reject')).toHaveCount(0);

  await longTake.getByTestId('gallery-card-take-reject').click();
  await expect
    .poll(async () => (await storedScene(page))?.takes?.find(take => take.id === LONG)?.review, {
      timeout: 20_000,
    })
    .toBe('rejected');
  await expect(longTake.getByTestId('gallery-card-take-rejected')).toBeVisible();

  await longTake.getByTestId('gallery-card-take-keep').click();
  await expect.poll(async () => (await storedScene(page))?.keptTakeId, { timeout: 20_000 }).toBe(LONG);
  await expect(longTake.getByTestId('gallery-card-take-kept')).toBeVisible();
  await expect(shortTake.getByTestId('gallery-card-take-kept')).toHaveCount(0);
}

test('desk Gallery Compare: two clips play in sync, with keys, and Keep / Reject write the Shot', async ({
  page,
}) => {
  await ensureStudioWorkspace(page);
  await seed(page);
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);

  for (const id of [`${SHORT}-entry`, `${LONG}-entry`]) {
    const card = page.locator(`[data-gallery-entry="${id}"]`);
    await expect(card).toBeVisible({ timeout: 20_000 });
    await card.hover();
    await card.locator('[data-gallery-select]').check();
  }
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  const view = page.getByTestId('gallery-compare').getByTestId('clip-compare');
  await expect(view).toBeVisible({ timeout: 20_000 });
  await expect(view).toHaveAttribute('data-layout', 'desk');
  await expect(view.getByTestId('clip-compare-keys')).toBeVisible();

  // Keys work as soon as Compare opens, with no click first: K plays and pauses.
  await expect(view).toHaveAttribute('data-ready', 'true', { timeout: 20_000 });
  await page.keyboard.press('k');
  await expect(view).toHaveAttribute('data-playing', 'true');
  await page.keyboard.press('k');
  await expect(view).toHaveAttribute('data-playing', 'false');
  // Focus elsewhere in the Compare dialog (on the dialog itself): the keys still reach the view.
  await view.getByTestId('clip-compare-scrub').fill('0');
  await page.getByTestId('gallery-compare').focus();
  await page.keyboard.press('k');
  await expect(view).toHaveAttribute('data-playing', 'true');
  await page.keyboard.press('k');
  await expect(view).toHaveAttribute('data-playing', 'false');

  await checkSyncedPlayback(page, view);

  // Keys: → and ← step a frame, I / O set the loop, X clears it, 1 / 2 solo, 0 mutes all,
  // Space plays and pauses.
  await view.getByTestId('clip-compare-rule-shortest').click();
  await view.getByTestId('clip-compare-scrub').fill('0');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  const twoFrames = await num(view, 'data-time');
  expect(twoFrames).toBeGreaterThan(0);
  await page.keyboard.press('ArrowLeft');
  const oneFrame = await num(view, 'data-time');
  expect(oneFrame).toBeGreaterThan(0);
  expect(oneFrame).toBeLessThan(twoFrames);
  await page.keyboard.press('i');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('o');
  await expect(view.getByTestId('clip-compare-loop')).toBeVisible();
  await page.keyboard.press('x');
  await expect(view.getByTestId('clip-compare-loop')).toHaveCount(0);
  await page.keyboard.press('1');
  expect(await muted(view, 0)).toBe(false);
  await page.keyboard.press('2');
  expect(await muted(view, 1)).toBe(false);
  expect(await muted(view, 0)).toBe(true);
  await page.keyboard.press('0');
  expect(await muted(view, 1)).toBe(true);
  await view.getByTestId('clip-compare-scrub').focus();
  await page.keyboard.press(' ');
  await expect(view).toHaveAttribute('data-playing', 'true');
  await page.keyboard.press(' ');
  await expect(view).toHaveAttribute('data-playing', 'false');

  await checkTakeMarks(page, view);
});

test('phone Gallery: pick two clips, compare them in sync, and Keep / Reject write the Shot', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  await gotoStable(page, '/m/gallery');
  await dismissBlockingOverlays(page);

  await page.getByTestId('mobile-gallery-compare-start').click({ timeout: 30_000 });
  await expect(page.getByTestId('mobile-gallery-compare-open')).toBeDisabled();
  await page.locator(`[data-gallery-entry="${SHORT}-entry"]`).click();
  await page.locator(`[data-gallery-entry="${LONG}-entry"]`).click();
  await page.getByTestId('mobile-gallery-compare-open').click();

  const view = page.getByTestId('mobile-gallery-compare').getByTestId('clip-compare');
  await expect(view).toBeVisible({ timeout: 20_000 });
  await expect(view).toHaveAttribute('data-layout', 'phone');
  // Touch-sized controls.
  for (const id of ['clip-compare-play', 'clip-compare-frame-back', 'clip-compare-sound-0']) {
    const box = await view.getByTestId(id).boundingBox();
    expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(43);
  }
  const reject = await view
    .locator(`[data-entry-id="${LONG}-entry"]`)
    .getByTestId('gallery-card-take-reject')
    .boundingBox();
  expect(reject?.height ?? 0).toBeGreaterThanOrEqual(43);
  // No sideways scroll on the phone.
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
  ).toBe(true);

  await checkSyncedPlayback(page, view);
  await checkTakeMarks(page, view);
});
