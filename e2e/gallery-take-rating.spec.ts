import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { ensureStudioWorkspace } from './helpers/gallery';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Gallery item 5, PR 1 (2026-12-10): a rating given to a film take in the Gallery, on the desk
 * and on the phone, is written to the take on its Shot. Its note (here one a server run wrote)
 * stays as it is.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-take-rating';
const TAKE = 'e2e-take-rating-job';
const RUN_NOTE = 'version waiting';
const scene = {
  id: 'e2e-take-rating-scene',
  castId: CAST,
  name: 'Cafe',
  slot: { id: 'evening', label: 'Evening', location: 'cafe', line: 'Not here.' },
  dayMood: 'everyday',
  takes: [{ id: TAKE, promptId: TAKE, imageUrl: '/icon.svg?t=1', note: RUN_NOTE, at: 1 }],
  createdAt: 1,
  updatedAt: 1,
};
const entry = {
  // The entry's own id differs from the take's: the take is found by the entry's prompt id.
  id: 'e2e-take-rating-entry',
  promptId: TAKE,
  prompt: 'e2e take rating',
  model: 'qwen-image-2512',
  tool: 'day',
  comfyUrl: FAKE_COMFY_URL,
  status: 'completed',
  queuedAt: Date.now(),
  completedAt: Date.now(),
  images: [{ filename: 'e2e-take-rating.png', subfolder: '', type: 'output' }],
};

async function seed(page: Page): Promise<void> {
  await seedSettingsCacheOnNextLoad(
    page,
    { tools: { scene: { isolateSubject: false, scenes: [scene] } } },
    { once: true }
  );
  await page.addInitScript(item => {
    try {
      if (!window.sessionStorage.getItem('e2e-take-rating-gallery')) {
        window.sessionStorage.setItem('e2e-take-rating-gallery', '1');
        localStorage.setItem('comfyui-gallery-v1', JSON.stringify([item]));
      }
    } catch {
      // ignore
    }
  }, entry);
}

/** The stored take (tools.scene in IndexedDB: what syncs and what Shot reads). */
async function storedTake(page: Page): Promise<{ stars?: number; note?: string } | null> {
  const json = await page
    .evaluate(
      takeId =>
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
                takes?: Array<{ id: string }>;
              }>;
              const found = scenes.flatMap(item => item.takes ?? []).find(t => t.id === takeId);
              resolve(found ? JSON.stringify(found) : '');
            };
            get.onerror = () => {
              db.close();
              resolve('');
            };
          };
        }),
      TAKE
    )
    .catch(() => '');
  return json ? JSON.parse(json) : null;
}

test('desk Gallery: rating a film take writes its Shot stars, and its note stays', async ({
  page,
}) => {
  await ensureStudioWorkspace(page);
  await seed(page);
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);
  expect((await storedTake(page))?.stars).toBeUndefined();

  // Unreviewed turns review mode on: the card's Rate row.
  await page.getByTestId('gallery-stats-unreviewed').click();
  await expect(page.getByTestId('gallery-review-banner')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '4', exact: true }).first().click();

  await expect.poll(async () => (await storedTake(page))?.stars, { timeout: 20_000 }).toBe(4);
  expect((await storedTake(page))?.note).toBe(RUN_NOTE);
});

test('phone Gallery: rating a film take writes its Shot stars, and its note stays', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  await gotoStable(page, '/m/gallery');
  await dismissBlockingOverlays(page);
  expect((await storedTake(page))?.stars).toBeUndefined();

  await page.getByRole('button', { name: '5★', exact: true }).click({ timeout: 30_000 });

  await expect.poll(async () => (await storedTake(page))?.stars, { timeout: 20_000 }).toBe(5);
  expect((await storedTake(page))?.note).toBe(RUN_NOTE);
});
