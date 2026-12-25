import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { ensureStudioWorkspace } from './helpers/gallery';
import { putAppKv } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Gallery item 3 (2026-12-10): where a file is used. "Not used anywhere" shows only the files no
 * place uses; removing a used file warns and names every place, then Remove anyway or Cancel;
 * and when the check can't be made, the warning says so and still lets you choose.
 *
 * The places come from /api/gallery/usage, answered here by the test: seeding the shared test
 * server's saved work would reach every other spec's pull. The route's own reading of saved work
 * is covered by src/lib/play/gallery-usage-server.test.ts; here it is only asked, read only.
 */

const USED = {
  id: 'e2e-where-used-entry',
  promptId: 'e2e-where-used-job',
  prompt: 'e2e where used kept take',
  model: 'qwen-image-2512',
  tool: 'day',
  comfyUrl: FAKE_COMFY_URL,
  status: 'completed',
  queuedAt: Date.now(),
  completedAt: Date.now(),
  images: [{ filename: 'e2e-where-used.png', subfolder: '', type: 'output' }],
};
const LOOSE = {
  ...USED,
  id: 'e2e-where-loose-entry',
  promptId: 'e2e-where-loose-job',
  prompt: 'e2e where used loose still',
  queuedAt: Date.now() - 1_000,
  completedAt: Date.now() - 1_000,
  images: [{ filename: 'e2e-where-loose.png', subfolder: '', type: 'output' }],
};

const RECORDS = [
  {
    kind: 'kept-take',
    label: 'Shot “Cafe”',
    href: '/scene?scene=e2e-cafe',
    refs: [USED.promptId],
  },
  { kind: 'film', label: 'Film “Sunday”', href: `/gallery?focus=x`, refs: [USED.id] },
];

async function answerUsage(page: Page, answer: 'records' | 'fail'): Promise<void> {
  await page.route(/\/api\/gallery\/usage(?:\?.*)?$/, route =>
    answer === 'records'
      ? route.fulfill({
          json: {
            available: true,
            complete: true,
            sources: ['films', 'cast-plates', 'play'],
            failed: [],
            records: RECORDS,
          },
        })
      : route.fulfill({ status: 500, json: { error: 'boom' } })
  );
}

async function seed(page: Page): Promise<void> {
  await page.addInitScript(
    items => {
      try {
        if (!window.sessionStorage.getItem('e2e-where-used-gallery')) {
          window.sessionStorage.setItem('e2e-where-used-gallery', '1');
          localStorage.setItem('comfyui-gallery-v1', JSON.stringify(items));
        }
      } catch {
        // ignore
      }
    },
    [USED, LOOSE]
  );
}

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

test('the usage route answers, read only', async ({ page }) => {
  const response = await page.request.get('/api/gallery/usage');
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { available?: boolean; complete?: boolean };
  // A test server with saved work answers whole; one without says it can't read.
  if (body.available) expect(body.complete).toBe(true);
  else expect(body).toHaveProperty('reason');
});

test('desk Gallery: Not used anywhere, and removing a used file names every place', async ({
  page,
}) => {
  await ensureStudioWorkspace(page);
  await answerUsage(page, 'records');
  await seed(page);
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);
  await page.waitForLoadState('networkidle');

  const usedCard = page.getByRole('article').filter({ hasText: USED.prompt });
  const looseCard = page.getByRole('article').filter({ hasText: LOOSE.prompt });
  await expect(usedCard).toHaveCount(1, { timeout: 15_000 });
  await expect(looseCard).toHaveCount(1);

  await page.getByTestId('gallery-filter-unused').click();
  await expect(page.getByTestId('gallery-unused-note')).toContainText('Files no Shot, Cut version');
  await expect(looseCard).toHaveCount(1);
  await expect(usedCard).toHaveCount(0);
  await page.getByTestId('gallery-filter-unused').click();
  await expect(usedCard).toHaveCount(1);

  // Remove the used one: the warning names both places; Cancel keeps it.
  await usedCard.getByTestId('gallery-card-menu').click();
  await page.getByRole('menuitem', { name: 'Remove from gallery' }).click();
  const warning = page.getByTestId('gallery-remove-used');
  await expect(warning).toBeVisible({ timeout: 15_000 });
  const places = warning.getByTestId('gallery-remove-use');
  await expect(places).toHaveText(['Kept take · Shot “Cafe”', 'Finished film · Film “Sunday”']);
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(warning).toHaveCount(0);
  await expect(usedCard).toHaveCount(1);

  // Remove anyway: it goes.
  await usedCard.getByTestId('gallery-card-menu').click();
  await page.getByRole('menuitem', { name: 'Remove from gallery' }).click();
  await expect(warning).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(usedCard).toHaveCount(0);
});

// Seasons are only in this browser: the server's answer names no use (#691).
test('desk Gallery: a season’s still counts as used, and removing it names the episode', async ({
  page,
}) => {
  await ensureStudioWorkspace(page);
  await page.route(/\/api\/gallery\/usage(?:\?.*)?$/, route =>
    route.fulfill({
      json: {
        available: true,
        complete: true,
        sources: ['films', 'cast-plates', 'play'],
        failed: [],
        records: [],
      },
    })
  );
  await seed(page);
  const now = Date.now();
  // From a static page: no app page open that could write or hold the database.
  await page.goto('/manifest.json');
  await putAppKv(page, {
    'play-series-v1': {
      version: 1,
      series: [
        {
          id: 's1',
          characterId: 'e2e-season',
          title: 'Season Lead · Season 1',
          createdAt: now,
          updatedAt: now,
          episodes: [
            {
              id: 'e1',
              cutAt: now,
              filename: 'e2e-season-film.webm',
              day: {
                slots: [],
                stills: [{ slotId: 'morning', promptId: USED.promptId, status: 'completed' }],
              },
            },
          ],
        },
      ],
    },
  });
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);
  await page.waitForLoadState('networkidle');

  const seasonCard = page.getByRole('article').filter({ hasText: USED.prompt });
  const looseCard = page.getByRole('article').filter({ hasText: LOOSE.prompt });
  await expect(seasonCard).toHaveCount(1, { timeout: 15_000 });

  await page.getByTestId('gallery-filter-unused').click();
  await expect(page.getByTestId('gallery-unused-note')).toContainText('Files no Shot, Cut version');
  await expect(looseCard).toHaveCount(1);
  await expect(seasonCard).toHaveCount(0);
  await page.getByTestId('gallery-filter-unused').click();
  await expect(seasonCard).toHaveCount(1);

  await seasonCard.getByTestId('gallery-card-menu').click();
  await page.getByRole('menuitem', { name: 'Remove from gallery' }).click();
  const warning = page.getByTestId('gallery-remove-used');
  await expect(warning.getByTestId('gallery-remove-use')).toHaveText(
    ['Reference · Season Lead · Season 1, episode 1'],
    { timeout: 15_000 }
  );
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(warning).toHaveCount(0);
  await expect(seasonCard).toHaveCount(1);
});

test('desk Gallery: when the check fails, removing says so and still offers both', async ({
  page,
}) => {
  await ensureStudioWorkspace(page);
  await answerUsage(page, 'fail');
  await seed(page);
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);
  await page.waitForLoadState('networkidle');

  const usedCard = page.getByRole('article').filter({ hasText: USED.prompt });
  await expect(usedCard).toHaveCount(1, { timeout: 15_000 });

  // The filter shows nothing as unused, and says why.
  await page.getByTestId('gallery-filter-unused').click();
  await expect(page.getByTestId('gallery-unused-unavailable')).toBeVisible({ timeout: 15_000 });
  await expect(usedCard).toHaveCount(0);
  await page.getByTestId('gallery-filter-unused').click();

  await usedCard.getByTestId('gallery-card-menu').click();
  await page.getByRole('menuitem', { name: 'Remove from gallery' }).click();
  await expect(page.getByTestId('gallery-remove-unchecked')).toContainText(
    'Couldn’t check where this file is used'
  );
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(usedCard).toHaveCount(1);
});

test('phone Gallery: Not used anywhere, where it’s used, and the remove warning', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await answerUsage(page, 'records');
  await seed(page);
  await gotoStable(page, '/m/gallery');
  await dismissBlockingOverlays(page);

  const usedTile = page.getByRole('button', { name: USED.prompt });
  const looseTile = page.getByRole('button', { name: LOOSE.prompt });
  await expect(usedTile).toHaveCount(1, { timeout: 30_000 });

  await page.getByTestId('mobile-gallery-filter-unused').click();
  await expect(page.getByTestId('mobile-gallery-unused-note')).toContainText(
    'Files no Shot, Cut version'
  );
  await expect(looseTile).toHaveCount(1);
  await expect(usedTile).toHaveCount(0);
  await page.getByTestId('mobile-gallery-filter-unused').click();

  await usedTile.click();
  const where = page.getByTestId('gallery-where-used');
  await expect(where.getByTestId('gallery-where-used-item')).toHaveText([
    'Kept take · Shot “Cafe”',
    'Finished film · Film “Sunday”',
  ]);
  await expect(where.getByRole('link', { name: 'Shot “Cafe”' })).toHaveAttribute(
    'href',
    '/scene?scene=e2e-cafe'
  );

  await page.getByTestId('mobile-gallery-remove').click();
  const warning = page.getByTestId('gallery-remove-used');
  await expect(warning.getByTestId('gallery-remove-use')).toHaveText([
    'Kept take · Shot “Cafe”',
    'Finished film · Film “Sunday”',
  ]);
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(usedTile).toHaveCount(1);
});
