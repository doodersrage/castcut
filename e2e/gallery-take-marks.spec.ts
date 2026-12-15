import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { ensureStudioWorkspace } from './helpers/gallery';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Gallery item 5, PR 1 remainder (2026-12-10): a film take's card and lightbox show its Shot
 * marks (Kept, Rejected, its note, "Looks wrong"), and set Keep, Reject and the note on its Shot.
 * The kept take can't be rejected.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-take-marks';
const KEPT = 'e2e-take-marks-kept';
const OTHER = 'e2e-take-marks-other';
const RUN_NOTE = 'version waiting';
const scene = {
  id: 'e2e-take-marks-scene',
  castId: CAST,
  name: 'Cafe',
  slot: { id: 'evening', label: 'Evening', location: 'cafe', line: 'Not here.' },
  dayMood: 'everyday',
  takes: [
    { id: KEPT, promptId: KEPT, imageUrl: '/icon.svg?t=1', at: 1 },
    { id: OTHER, promptId: OTHER, imageUrl: '/icon.svg?t=2', note: RUN_NOTE, at: 2 },
  ],
  keptTakeId: KEPT,
  createdAt: 1,
  updatedAt: 1,
};
const entryOf = (takeId: string, at: number, extra: Record<string, unknown> = {}) => ({
  id: `${takeId}-entry`,
  promptId: takeId,
  prompt: `e2e take marks ${takeId}`,
  model: 'qwen-image-2512',
  tool: 'day',
  comfyUrl: FAKE_COMFY_URL,
  status: 'completed',
  queuedAt: at,
  completedAt: at,
  images: [{ filename: `${takeId}.png`, subfolder: '', type: 'output' }],
  ...extra,
});
const now = Date.now();
const entries = [
  entryOf(KEPT, now - 1000),
  entryOf(OTHER, now - 2000, { playerVerdict: { verdict: 'looks-wrong', at: now } }),
];

async function seed(page: Page): Promise<void> {
  await seedSettingsCacheOnNextLoad(
    page,
    { tools: { scene: { isolateSubject: false, scenes: [scene] } } },
    { once: true }
  );
  await page.addInitScript(items => {
    try {
      if (!window.sessionStorage.getItem('e2e-take-marks-gallery')) {
        window.sessionStorage.setItem('e2e-take-marks-gallery', '1');
        localStorage.setItem('comfyui-gallery-v1', JSON.stringify(items));
      }
    } catch {
      // ignore
    }
  }, entries);
}

type StoredScene = {
  keptTakeId?: string;
  takes?: Array<{ id: string; note?: string; review?: string }>;
};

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

const takeOf = (stored: StoredScene | null, id: string) =>
  stored?.takes?.find(take => take.id === id);

test('desk Gallery cards: a take shows its Shot marks, and Reject and Keep write its Shot', async ({
  page,
}) => {
  await ensureStudioWorkspace(page);
  await seed(page);
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);

  const keptCard = page.locator(`[data-gallery-entry="${KEPT}-entry"]`);
  const otherCard = page.locator(`[data-gallery-entry="${OTHER}-entry"]`);
  await expect(keptCard.getByTestId('gallery-card-take-kept')).toBeVisible({ timeout: 20_000 });
  // Both takes are on one Shot, so they share a stack with the kept take on top (Gallery item 4).
  // Open it: each take's card keeps its own marks inside the stack.
  await expect(otherCard).toHaveCount(0);
  await page.getByTestId('gallery-stack-badge').click();
  await expect(otherCard.getByTestId('gallery-card-looks-wrong')).toBeVisible();
  await expect(otherCard.getByTestId('gallery-card-take-note')).toHaveAttribute('title', RUN_NOTE);

  // The kept take offers no Reject.
  await keptCard.hover();
  await expect(keptCard.getByTestId('gallery-card-take-keep')).toHaveCount(0);
  await expect(keptCard.getByTestId('gallery-card-take-reject')).toHaveCount(0);

  await otherCard.hover();
  await otherCard.getByTestId('gallery-card-take-reject').click();
  await expect
    .poll(async () => takeOf(await storedScene(page), OTHER)?.review, { timeout: 20_000 })
    .toBe('rejected');
  await expect(otherCard.getByTestId('gallery-card-take-rejected')).toBeVisible();

  // Keeping a rejected take restores it, as Shot does; the note stays.
  await otherCard.hover();
  await otherCard.getByTestId('gallery-card-take-keep').click();
  await expect.poll(async () => (await storedScene(page))?.keptTakeId, { timeout: 20_000 }).toBe(OTHER);
  const stored = await storedScene(page);
  expect(takeOf(stored, OTHER)?.review).toBeUndefined();
  expect(takeOf(stored, OTHER)?.note).toBe(RUN_NOTE);
  await expect(otherCard.getByTestId('gallery-card-take-kept')).toBeVisible();
  await expect(keptCard.getByTestId('gallery-card-take-kept')).toHaveCount(0);
});

test('desk Gallery lightbox: a take’s note and Reject are its Shot’s', async ({ page }) => {
  await ensureStudioWorkspace(page);
  await seed(page);
  await gotoStable(page, `/gallery?lightbox=${OTHER}-entry`);
  await dismissBlockingOverlays(page);

  const lightbox = page.getByTestId('image-lightbox');
  await expect(lightbox).toBeVisible({ timeout: 20_000 });
  await lightbox.getByTestId('lightbox-actions-toggle').click();
  await expect(lightbox.getByTestId('lightbox-take-looks-wrong')).toBeVisible();
  await expect(lightbox.getByTestId('lightbox-take-kept')).toHaveCount(0);

  await lightbox.getByRole('button', { name: /Details/i }).click();
  const note = lightbox.getByTestId('lightbox-note');
  await expect(note).toHaveValue(RUN_NOTE, { timeout: 10_000 });
  await note.fill('hands fixed');
  await note.blur();
  await expect
    .poll(async () => takeOf(await storedScene(page), OTHER)?.note, { timeout: 20_000 })
    .toBe('hands fixed');

  await lightbox.getByTestId('lightbox-take-reject').click();
  await expect
    .poll(async () => takeOf(await storedScene(page), OTHER)?.review, { timeout: 20_000 })
    .toBe('rejected');
  await expect(lightbox.getByTestId('lightbox-take-rejected')).toBeVisible();
  await expect(lightbox.getByTestId('lightbox-take-restore')).toBeVisible();
});
