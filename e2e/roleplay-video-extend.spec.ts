import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { openStoryOptions } from './helpers/story';

test.beforeEach(async ({ page }) => {
  await ensureAuthenticated(page);
});

test('roleplay still/clip toggle is visible', async ({ page }) => {
  // Story only shows beat controls once a Cast lead exists. Seeded through IndexedDB and the
  // localStorage mirrors together: a localStorage-only seed lost to the empty IndexedDB copy on
  // hydrate (the controls never came, 1 in ~3 full runs under load).
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: 'e2e-rp-toggle' },
    characters: {
      version: 1,
      characters: [{ id: 'e2e-rp-toggle', name: 'RP Toggle', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
  });
  await gotoStable(page, '/story?character=e2e-rp-toggle');
  await expect(page.getByRole('heading', { name: /^Story$/i, level: 1 })).toBeVisible({
    timeout: 30_000,
  });
  // The beat controls follow the Cast store's hydrate, not the heading. "Each scene makes" is
  // behind Story options (the pinned panel stays slim, 2026-12-11).
  await expect(page.getByTestId('story-options-toggle')).toBeVisible({ timeout: 30_000 });
  await openStoryOptions(page);
  await expect(page.getByRole('button', { name: 'Still', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  // One choice: a still per scene, or a still and its clip.
  const clip = page.getByRole('button', { name: 'Still + clip', exact: true });
  await expect(clip).toBeVisible();
  await expect(async () => {
    await clip.click();
    await expect(clip).toHaveAttribute('data-active', 'true', { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
});

test('video tool exposes the extend clip chip', async ({ page }) => {
  await gotoStable(page, '/video');
  await expect(page.getByRole('heading', { name: /^Video$/i })).toBeVisible({
    timeout: 30_000,
  });
  const extend = page.getByRole('button', { name: 'Extend clip', exact: true });
  await expect(extend).toBeVisible();
  // A click before hydration is dropped (failed 2 runs in ~10 under load): retry until it takes.
  await expect(async () => {
    await extend.click();
    await expect(extend).toHaveAttribute('data-active', 'true', { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByText(/Parent clip/i).first()).toBeVisible();
});
