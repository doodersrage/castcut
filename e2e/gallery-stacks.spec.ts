import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { ensureStudioWorkspace } from './helpers/gallery';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Gallery item 4 (2026-12-10): a Shot's takes (and an upscale of one) sit in one stack, the kept
 * take on top with a count; closed, actions reach the top only; open, every file; Flat shows every
 * file and is remembered. Desk and phone.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const KEPT = 'e2e-stack-take-2';
const takeIds = [1, 2, 3, 4].map(n => `e2e-stack-take-${n}`);
const scene = {
  id: 'e2e-stack-scene',
  castId: 'e2e-stack-cast',
  name: 'Cafe',
  slot: { id: 'evening', label: 'Evening', location: 'cafe', line: 'Not here.' },
  dayMood: 'everyday',
  takes: takeIds.map((id, index) => ({ id, promptId: id, imageUrl: '/icon.svg?t=1', at: index + 1 })),
  keptTakeId: KEPT,
  createdAt: 1,
  updatedAt: 1,
};

function galleryEntry(id: string, promptId: string, minutesAgo: number, extra: object = {}) {
  const at = Date.now() - minutesAgo * 60_000;
  return {
    id,
    promptId,
    prompt: `e2e stack ${id}`,
    model: 'qwen-image-2512',
    tool: 'day',
    comfyUrl: FAKE_COMFY_URL,
    status: 'completed',
    queuedAt: at,
    completedAt: at,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...extra,
  };
}

// Entry ids differ from take ids: a take is found by the entry's prompt id. Takes are an hour
// apart so they never form a run block.
const entries = [
  ...takeIds.map((takeId, index) => galleryEntry(`entry-${takeId}`, takeId, (index + 1) * 60)),
  // An upscale of take 3, made last: newest, but the kept take stays on top.
  galleryEntry('e2e-stack-upscale', 'e2e-stack-upscale-job', 5, {
    tool: 'upscale',
    derivedKind: 'upscale',
    parentGalleryEntryId: `entry-${takeIds[2]}`,
  }),
  galleryEntry('e2e-stack-loose', 'e2e-stack-loose-job', 400, { tool: 'generate' }),
];

async function seed(page: Page): Promise<void> {
  await seedSettingsCacheOnNextLoad(
    page,
    { tools: { scene: { isolateSubject: false, scenes: [scene] } } },
    { once: true }
  );
  await page.addInitScript(items => {
    try {
      if (!window.sessionStorage.getItem('e2e-stacks-gallery')) {
        window.sessionStorage.setItem('e2e-stacks-gallery', '1');
        localStorage.setItem('comfyui-gallery-v1', JSON.stringify(items));
        localStorage.removeItem('gallery-stacks-v1');
      }
    } catch {
      // ignore
    }
  }, entries);
}

test('desk Gallery: a Shot stacks under its kept take; open/closed decide what actions reach; Flat is remembered', async ({
  page,
}) => {
  await ensureStudioWorkspace(page);
  await seed(page);
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);

  const badge = page.getByTestId('gallery-stack-badge');
  await expect(badge).toHaveText('Stack · 5', { timeout: 30_000 });
  // The top is the kept take, not the newer upscale.
  await expect(page.locator(`[data-testid="gallery-stack"] [data-gallery-entry="entry-${KEPT}"]`)).toBeVisible();
  // The closed stack's top keeps its take marks (Gallery item 5): the kept take shows Kept.
  await expect(
    page.locator(`[data-gallery-entry="entry-${KEPT}"]`).getByTestId('gallery-card-take-kept')
  ).toBeVisible();
  await expect(page.locator('[data-gallery-entry]')).toHaveCount(2);
  await expect(page.getByTestId('gallery-stacks-hidden')).toHaveText('4 more in 1 closed stack');
  // Select-all and the selection count are Manage's.
  await page.getByRole('tab', { name: 'Manage' }).click();
  const selectVisible = page.getByRole('button', { name: /^Select visible/ });
  await expect(selectVisible).toHaveText('Select visible (2)');

  // Open: every file of the stack shows, and select-all reaches them all.
  await badge.click();
  await expect(page.locator('[data-gallery-entry]')).toHaveCount(6);
  await expect(page.getByTestId('gallery-stack-member-badge')).toHaveCount(4);
  await expect(page.getByTestId('gallery-stack-badge')).toHaveText('Stack · 1 of 5');
  await selectVisible.click();
  await expect(page.getByTestId('gallery-contact-sheet-selected')).toHaveText('Contact sheet (6)');

  // Close: the hidden members leave the selection — actions reach the top (and the loose file).
  await page.getByTestId('gallery-stack-badge').click();
  await expect(page.locator('[data-gallery-entry]')).toHaveCount(2);
  await expect(page.getByTestId('gallery-contact-sheet-selected')).toHaveText('Contact sheet (2)');

  // Flat: every file on its own, and it stays Flat after a reload.
  await page.getByTestId('gallery-stacks-flat').click();
  await expect(page.locator('[data-gallery-entry]')).toHaveCount(6);
  await expect(page.getByTestId('gallery-stack-badge')).toHaveCount(0);
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.locator('[data-gallery-entry]')).toHaveCount(6, { timeout: 30_000 });
  await expect(page.getByTestId('gallery-stack-badge')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('gallery-stacks-v1'))).toBe('flat');

  // Selected in Flat, then stacked: the files the stack hides leave the selection.
  await page.getByRole('tab', { name: 'Manage' }).click();
  await page.getByRole('button', { name: /^Select visible/ }).click();
  await expect(page.getByTestId('gallery-contact-sheet-selected')).toHaveText('Contact sheet (6)');
  await page.getByTestId('gallery-stacks-stacked').click();
  await expect(page.getByTestId('gallery-stack-badge')).toHaveText('Stack · 5');
  await expect(page.getByTestId('gallery-contact-sheet-selected')).toHaveText('Contact sheet (2)');
});

test('phone Gallery: a Shot stacks as one tile with a count; open, close and Flat', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  await gotoStable(page, '/m/gallery');
  await dismissBlockingOverlays(page);

  // The tiles, not the "Not used anywhere" toggle (Gallery item 3), which is pressed-or-not too.
  const tiles = page
    .getByTestId('mobile-gallery')
    .locator('button[aria-pressed]:not([data-testid="mobile-gallery-filter-unused"])');
  await expect(page.getByTestId('mobile-gallery-stack-count')).toHaveText('×5', {
    timeout: 30_000,
  });
  await expect(tiles).toHaveCount(2);
  await expect(page.getByTestId('mobile-gallery-stacks-hidden')).toHaveText('4 more in stacks');

  // The stack's tile is selected first (it is the newest top); open it from the Selected panel.
  await page.getByTestId('mobile-gallery-stack-tile').click();
  await page.getByTestId('mobile-gallery-stack-toggle').click();
  await expect(tiles).toHaveCount(6);
  await expect(page.getByTestId('mobile-gallery-stack-count').first()).toHaveText('1/5');
  await page.getByTestId('mobile-gallery-stack-toggle').click();
  await expect(tiles).toHaveCount(2);

  await page.getByTestId('mobile-gallery-stacks-flat').click();
  await expect(tiles).toHaveCount(6);
  await expect(page.getByTestId('mobile-gallery-stack-count')).toHaveCount(0);
  await page.reload();
  await expect(tiles).toHaveCount(6, { timeout: 30_000 });
  await page.getByTestId('mobile-gallery-stacks-stacked').click();
  await expect(tiles).toHaveCount(2);
});
