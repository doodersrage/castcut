import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { openShortSetup } from './helpers/day';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { routeFetchRead } from './helpers/read-retry';
import { isolateServerStorage } from './helpers/storage';

/**
 * Mood 5B, outcome (c) (2026-12-16): no moment of a Short is read for whether it is intimate — so
 * under the Short's mood picker, while Intimate is picked, one note says the mood applies to every
 * moment and how to change one. Desk and phone; another mood hides it.
 */
const CAST = 'e2e-short-intimate-note';
const NOTE =
  'The Intimate mood applies to every moment of this Short. Set a Shot’s own mood to change one.';

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/** The server reports adult content on (as play-campaign.spec.ts reportIntimateOn). */
async function intimateOn(page: Page) {
  await page.route('**/api/health', async route => {
    const response = await routeFetchRead(route).catch(() => null);
    const body = (response ? await response.json().catch(() => ({})) : {}) as Record<
      string,
      unknown
    >;
    await route.fulfill({
      json: {
        ...body,
        serverEnv: {
          groups: [{ fields: [{ key: 'PROMPT_NSFW_GENERATOR_ENABLED', value: 'true' }] }],
        },
      },
    });
  });
}

async function seed(page: Page) {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [
        { id: CAST, name: 'Ana', version: 1, updatedAt: Date.now(), descriptor: 'a woman' },
      ],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: CAST,
        dayMood: 'everyday',
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'evening', label: 'Evening', location: 'sofa', sceneHints: 'reads' },
        ],
      },
    },
  });
}

for (const where of [
  { name: 'desk', path: `/day?character=${CAST}` },
  { name: 'phone', path: `/m/day?character=${CAST}`, phone: true },
]) {
  test(`${where.name}: picking Intimate says it applies to every moment; another mood hides it`, async ({
    page,
  }) => {
    if (where.phone) await page.setViewportSize({ width: 390, height: 844 });
    await intimateOn(page);
    await seed(page);
    await gotoStable(page, where.path);
    await dismissBlockingOverlays(page);
    await openShortSetup(page);
    const note = page.getByTestId('short-intimate-every-moment');
    await expect(page.getByTestId('day-rating-general').first()).toBeVisible({ timeout: 30_000 });
    await expect(note).toHaveCount(0);
    await page.getByTestId('day-rating-adult').first().click();
    await expect(note).toHaveCount(1);
    await expect(note).toHaveText(NOTE);
    await expect(note).toBeVisible();
    await page.getByTestId('day-rating-general').first().click();
    await expect(note).toHaveCount(0);
  });
}
