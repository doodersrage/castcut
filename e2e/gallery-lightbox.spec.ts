import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { ensureStudioWorkspace, seedGalleryLightboxFixtures } from './helpers/gallery';
import { replaceGalleryIdb } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL, startFakeComfyUi } from './helpers/fake-comfyui';

test.beforeEach(async ({ page }) => {
  // Before the first page load, which pulls the server's deletions: the Gallery's Restore test
  // (gallery-interaction.spec.ts) leaves e2e-gallery-fixture deleted there, its restored copy under
  // a new id. The deep link then opened the copy, or nothing.
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

test('lightbox opens, rates, expands actions, and navigates', async ({ page }) => {
  await seedGalleryLightboxFixtures(page);
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);

  await expect(page.getByTestId('gallery-card-review-note').first()).toBeVisible({
    timeout: 15_000,
  });

  await page.getByRole('button', { name: 'Open image preview' }).first().click();
  const lightbox = page.getByTestId('image-lightbox');
  await expect(lightbox).toBeVisible({ timeout: 15_000 });

  await lightbox.getByRole('button', { name: '3★' }).click();
  await expect(lightbox.getByRole('button', { name: '3★' })).toBeVisible();

  const actionsToggle = lightbox.getByTestId('lightbox-actions-toggle');
  await actionsToggle.click();
  await expect(lightbox.getByTestId('lightbox-actions-rail')).toBeVisible();

  const next = lightbox.getByRole('button', { name: 'Next image' });
  if (await next.isEnabled()) {
    await next.click();
    await expect(lightbox.getByText(/Image 2 of/i)).toBeVisible();
    await lightbox.getByRole('button', { name: 'Previous image' }).click();
    await expect(lightbox.getByText(/Image 1 of/i)).toBeVisible();
  }

  await lightbox.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(lightbox).toHaveCount(0);
});

test('lightbox favorite toggle and review note controls work', async ({ page }) => {
  await seedGalleryLightboxFixtures(page);
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);

  await page.getByRole('button', { name: 'Open image preview' }).first().click();
  const lightbox = page.getByTestId('image-lightbox');
  await expect(lightbox).toBeVisible({ timeout: 15_000 });

  const favorite = lightbox.getByRole('button', { name: /Fav/i }).first();
  await expect(favorite).toBeVisible({ timeout: 10_000 });
  await favorite.click();
  await expect(lightbox.getByRole('button', { name: /★ Fav/i })).toBeVisible({ timeout: 10_000 });

  await lightbox.getByRole('button', { name: /Details/i }).click();
  const note = lightbox.getByPlaceholder(/Quick note for this output/i);
  await expect(note).toBeVisible({ timeout: 10_000 });
  await note.fill('e2e keeper note');
  await expect(note).toHaveValue('e2e keeper note');

  await lightbox.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(lightbox).toHaveCount(0);
});

test('gallery deep-links into lightbox via ?lightbox=', async ({ page }) => {
  await seedGalleryLightboxFixtures(page);
  await gotoStable(page, '/gallery?lightbox=e2e-gallery-fixture');
  await dismissBlockingOverlays(page);

  const lightbox = page.getByTestId('image-lightbox');
  await expect(lightbox).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(/lightbox=e2e-gallery-fixture/);
});

// 2026-11-29: the open viewer went by its place in the list. A newer item synced in ahead of it
// showed instead, and the rating went on that one.
test.describe('the list changes under the open picture', () => {
  // The app's service worker fetches pictures itself, past the stub below: Download got a 502.
  test.use({ serviceWorkers: 'block' });
  // Download asks the server first (page-export-held.ts), which reads the picture from the test
  // server's ComfyUI: a stand-in answers, as the page's own stub below does. With none, the
  // server can't read it and the page rightly leaves it out ("couldn't be checked just now").
  let comfy: Awaited<ReturnType<typeof startFakeComfyUi>> | null = null;
  test.beforeAll(async () => {
    comfy = await startFakeComfyUi({ port: Number(new URL(FAKE_COMFY_URL).port), renderMs: 0 });
  });
  test.afterAll(async () => {
    await comfy?.close();
    comfy = null;
  });

  test('the open picture stays, and is the one acted on, when a newer one lands', async ({ page }) => {
    const now = Date.now();
    const newer = {
      id: 'e2e-lightbox-newer',
      promptId: 'e2e-lightbox-newer',
      prompt: 'a newer render',
      model: 'qwen-image-2512',
      tool: 'topics',
      comfyUrl: FAKE_COMFY_URL,
      status: 'completed',
      queuedAt: now + 60_000,
      completedAt: now + 60_000,
      images: [{ filename: 'e2e-newer.png', subfolder: '', type: 'output' }],
    };
    // The Gallery's own pull as it opens, answered once the picture is open.
    let hold = false;
    let held = 0;
    let release = () => {};
    const released = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route(/\/api\/storage(?:\?.*)?$/, async route => {
      const request = route.request();
      if (request.method() === 'GET') {
        return route.fulfill({
          json: { enabled: true, namespaces: ['comfy-gallery', 'gallery-deleted-ids'] },
        });
      }
      if (request.method() === 'POST') return route.fulfill({ json: { ok: true } });
      if (!hold || new URL(request.url()).searchParams.get('namespace') !== 'comfy-gallery') {
        return route.fulfill({ json: { data: null } });
      }
      held += 1;
      await released;
      // (The page may be gone by then.)
      await route.fulfill({ json: { data: [newer] } }).catch(() => undefined);
    });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );
    await page.route('**/api/comfyui/view**', route =>
      route.fulfill({ status: 200, contentType: 'image/png', body: png })
    );
    await seedGalleryLightboxFixtures(page);
    hold = true;
    await gotoStable(page, '/gallery?lightbox=e2e-gallery-fixture');
    await dismissBlockingOverlays(page);
    const lightbox = page.getByTestId('image-lightbox');
    await expect(lightbox).toBeVisible({ timeout: 15_000 });
    await expect(lightbox.getByText(/Image 1 of 2/i)).toBeVisible();
    await lightbox.getByRole('button', { name: /Details/i }).click();
    const note = lightbox.getByPlaceholder(/Quick note for this output/i);
    await note.fill('half a note');
    await expect.poll(() => held, { timeout: 15_000 }).toBeGreaterThan(0);

    release();
    await expect(lightbox.getByText(/Image \d of 3/i)).toBeVisible({ timeout: 15_000 });
    await expect(lightbox.getByText(/Image 2 of 3/i)).toBeVisible();
    await expect(page).toHaveURL(/lightbox=e2e-gallery-fixture$/);
    await expect(note).toHaveValue('half a note');

    const download = page.waitForEvent('download');
    await lightbox.getByRole('button', { name: /^Download/ }).first().click();
    expect((await download).suggestedFilename()).toContain('e2e-fixture');
    await lightbox.getByRole('button', { name: /Fav/i }).first().click();
    await lightbox.getByRole('button', { name: '3★' }).click();
    const rated = () =>
      page.evaluate(
        () =>
          new Promise<string[]>(resolve => {
            const request = indexedDB.open('comfy-prompt-studio-v1');
            request.onsuccess = () => {
              const read = request.result
                .transaction('galleryEntries', 'readonly')
                .objectStore('galleryEntries')
                .getAll();
              read.onsuccess = () =>
                resolve(
                  (read.result as { id: string; reviewRating?: number; favorite?: boolean }[])
                    .filter(entry => entry.reviewRating || entry.favorite)
                    .map(entry => `${entry.id} ${entry.reviewRating} ${entry.favorite}`)
                );
            };
            request.onerror = () => resolve([]);
          })
      );
    await expect.poll(rated).toEqual(['e2e-gallery-fixture 3 true']);

    // Removed here: the next picture, as before — not the newer one, and not closed.
    await note.blur();
    await page.keyboard.press('Delete');
    await page.getByTestId('confirm-dialog-confirm').click();
    await expect(page).toHaveURL(/lightbox=e2e-gallery-fixture-b$/);
    await expect(lightbox.getByText(/Image 2 of 2/i)).toBeVisible();
  });
});

// M6 D21: a change to a field the IndexedDB writer didn't fingerprint (the review note, the
// checks, the adult check, stored media) never reached IndexedDB, and was gone after a reload.
test('a review note survives a reload', async ({ page }) => {
  await ensureStudioWorkspace(page);
  await gotoStable(page, '/gallery');
  await replaceGalleryIdb(page, [
    {
      id: 'e2e-note-reload',
      promptId: 'e2e-note-reload',
      prompt: 'review note reload fixture',
      model: 'qwen-image-2512',
      tool: 'generate',
      comfyUrl: FAKE_COMFY_URL,
      status: 'completed',
      queuedAt: Date.now(),
      completedAt: Date.now(),
      images: [{ filename: 'e2e-note-reload.png', subfolder: '', type: 'output' }],
    },
  ]);
  await page.reload();
  await dismissBlockingOverlays(page);

  await page.getByRole('button', { name: 'Open image preview' }).first().click();
  const lightbox = page.getByTestId('image-lightbox');
  await expect(lightbox).toBeVisible({ timeout: 15_000 });
  await lightbox.getByRole('button', { name: 'Details' }).click();
  const note = lightbox.getByPlaceholder('Quick note for this output…');
  await note.fill('keep for the bar scene');
  await note.blur();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('gallery-card-review-note')).toHaveCount(1);

  // In IndexedDB, not only in memory.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<string>(resolve => {
            const request = indexedDB.open('comfy-prompt-studio-v1');
            request.onsuccess = () => {
              const read = request.result
                .transaction('galleryEntries', 'readonly')
                .objectStore('galleryEntries')
                .get('e2e-note-reload');
              read.onsuccess = () =>
                resolve(String((read.result as { reviewNote?: string } | undefined)?.reviewNote ?? ''));
            };
            request.onerror = () => resolve('');
          })
      )
    )
    .toBe('keep for the bar scene');

  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('gallery-card-review-note')).toHaveCount(1, { timeout: 30_000 });
});
