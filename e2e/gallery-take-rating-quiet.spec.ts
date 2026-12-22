import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL, startFakeComfyUi } from './helpers/fake-comfyui';
import { ensureStudioWorkspace } from './helpers/gallery';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Gallery item 5, PR 2 (2026-12-10): 5★ on a film take in the Gallery queues nothing (no Max
 * upscale), while 5★ on a still that is no take still does — unless "Let ratings of film takes
 * teach the prompt tools" is on.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const port = Number(new URL(FAKE_COMFY_URL).port);
const TAKE = 'e2e-quiet-take';
const PLAIN = 'e2e-quiet-plain';
const scene = {
  id: 'e2e-quiet-scene',
  castId: 'e2e-quiet',
  name: 'Cafe',
  slot: { id: 'evening', label: 'Evening', location: 'cafe', line: 'Not here.' },
  dayMood: 'everyday',
  takes: [{ id: TAKE, promptId: TAKE, imageUrl: '/icon.svg?t=1', at: 1 }],
  createdAt: 1,
  updatedAt: 1,
};
const entryOf = (promptId: string, at: number) => ({
  id: `${promptId}-entry`,
  promptId,
  prompt: `e2e quiet ${promptId}`,
  model: 'qwen-image-2512',
  tool: 'day',
  comfyUrl: FAKE_COMFY_URL,
  status: 'completed',
  queuedAt: at,
  completedAt: at,
  images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
});

async function seed(page: Page, teach: boolean): Promise<void> {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      tools: { scene: { isolateSubject: false, scenes: [scene] } },
      ...(teach ? { comfyUi: { filmTakeRatingsTeach: true } } : {}),
    },
    { once: true }
  );
  const now = Date.now();
  await page.addInitScript(
    ({ items }) => {
      try {
        if (!window.sessionStorage.getItem('e2e-quiet-gallery')) {
          window.sessionStorage.setItem('e2e-quiet-gallery', '1');
          localStorage.setItem('comfyui-gallery-v1', JSON.stringify(items));
        }
      } catch {
        // ignore
      }
    },
    { items: [entryOf(TAKE, now - 1000), entryOf(PLAIN, now - 2000)] }
  );
}

async function rateFive(page: Page, promptId: string): Promise<void> {
  const card = page.locator(`[data-gallery-entry="${promptId}-entry"]`);
  await card.hover();
  await card.getByRole('button', { name: '5', exact: true }).click();
}

test('5★ on a film take queues nothing; 5★ on a plain still still upscales', async ({ page }) => {
  test.setTimeout(120_000);
  const comfy = await startFakeComfyUi({ port });
  try {
    await ensureStudioWorkspace(page);
    await seed(page, false);
    await gotoStable(page, '/gallery');
    await dismissBlockingOverlays(page);
    await page.getByTestId('gallery-stats-unreviewed').click();
    await expect(page.getByTestId('gallery-review-banner')).toBeVisible({ timeout: 15_000 });

    await rateFive(page, TAKE);
    // Long enough for the 5★ path to queue its upscale, as the plain still's does below.
    await page.waitForTimeout(5_000);
    expect(comfy.jobs.length, 'a film take’s 5★ queued a job').toBe(0);

    await rateFive(page, PLAIN);
    await expect.poll(() => comfy.jobs.length, { timeout: 30_000 }).toBeGreaterThan(0);
  } finally {
    await comfy.close();
  }
});

test('with the setting on, 5★ on a film take upscales as before', async ({ page }) => {
  test.setTimeout(120_000);
  const comfy = await startFakeComfyUi({ port });
  try {
    await ensureStudioWorkspace(page);
    await seed(page, true);
    await gotoStable(page, '/gallery');
    await dismissBlockingOverlays(page);
    await page.getByTestId('gallery-stats-unreviewed').click();
    await expect(page.getByTestId('gallery-review-banner')).toBeVisible({ timeout: 15_000 });

    await rateFive(page, TAKE);
    await expect.poll(() => comfy.jobs.length, { timeout: 30_000 }).toBeGreaterThan(0);
  } finally {
    await comfy.close();
  }
});

async function pickWinner(page: Page, winner: string): Promise<void> {
  for (const promptId of [TAKE, PLAIN]) {
    const card = page.locator(`[data-gallery-entry="${promptId}-entry"]`);
    await card.hover();
    await card.getByRole('checkbox', { name: 'Select entry' }).check();
  }
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  const column = page
    .locator('pre', { hasText: `e2e quiet ${winner}` })
    .locator('xpath=ancestor::*[.//button[normalize-space()="Pick winner"]][1]');
  await column.getByRole('button', { name: 'Pick winner' }).click();
}

for (const [winner, queues] of [
  [TAKE, false],
  [PLAIN, true],
] as const) {
  test(`Compare: a ${winner === TAKE ? 'take' : 'plain still'} picked as the winner ${
    queues ? 'is rated 5★ and upscales' : 'is not rated and queues nothing'
  }`, async ({ page }) => {
    test.setTimeout(120_000);
    const comfy = await startFakeComfyUi({ port });
    try {
      await ensureStudioWorkspace(page);
      await seed(page, false);
      await gotoStable(page, '/gallery');
      await dismissBlockingOverlays(page);
      await pickWinner(page, winner);
      if (queues) {
        await expect.poll(() => comfy.jobs.length, { timeout: 30_000 }).toBeGreaterThan(0);
      } else {
        await page.waitForTimeout(5_000);
        expect(comfy.jobs.length, 'a take picked as the winner queued a job').toBe(0);
      }
    } finally {
      await comfy.close();
    }
  });
}
