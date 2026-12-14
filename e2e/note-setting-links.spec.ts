import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { bestEngineSwitchPath, getModelsPath } from '../src/lib/app/ui-labels';

/**
 * A note that names a setting ("Quality → Advanced → Checks", "Settings → ComfyUI → Models →
 * Get models") shows the path as a link that opens it (NoteText, setting-links.ts): on the take
 * card the Checks link opens the Advanced drawer in place, at its Checks row; the Get models
 * link opens Settings on the Models section's Get models view. The phone page reads
 * ?advanced=checks too. No ComfyUI is reached: the take is seeded with its note.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const LEAD_ID = 'e2e-note-links-lead';

/** The hand-off note Fibo gives when Qwen-Image 2.1 Turbo isn't installed (client.ts), as shown. */
const NOTE = `Rendered on Rapid AIO, not Fibo 2.0 Edit Turbo: “Pick the best engine per pose” hands this pose to Rapid. Turning that off (Short or Shot page, ${bestEngineSwitchPath()}) won’t change it yet: Fibo doesn’t draw nude stills, and Qwen-Image 2.1 Turbo isn’t installed. To install it, go to ${getModelsPath()} and choose “Qwen-Image 2.1 Turbo (8-step)”.`;

async function seedShort(page: import('@playwright/test').Page) {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: LEAD_ID },
    tools: {
      day: {
        stillsCharacterId: LEAD_ID,
        slots: [{ id: 'morning', label: 'Morning', location: 'Kitchen', sceneHints: 'coffee' }],
        stills: [{ slotId: 'morning', promptId: 'p-note', status: 'queued', referenceNote: NOTE }],
      },
    },
    characters: {
      version: 1,
      characters: [
        {
          id: LEAD_ID,
          name: 'Lead',
          version: 1,
          updatedAt: Date.now(),
          reference: {
            originalFilename: 'lead-plate.png',
            originalUrl: '/icon.svg',
            isolatedFilename: 'lead-plate-cutout.png',
            isolatedUrl: '/icon.svg',
            isolated: true,
          },
          ipAdapter: { imageFilename: 'lead-face-1.png', imageUrl: '/icon.svg' },
        },
      ],
      removedIds: [],
    },
  });
}

test('a note’s setting paths are links that open the setting', async ({ page }) => {
  await seedShort(page);
  await gotoStable(page, `/day?character=${LEAD_ID}`);
  await dismissBlockingOverlays(page);

  // The take card: the note's words unchanged, its two paths links.
  const card = page.getByTestId('day-slot-reference-note-morning');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toHaveText(NOTE);
  const checks = card.getByTestId('note-link-advanced-checks');
  await expect(checks).toHaveText(bestEngineSwitchPath());
  await expect(card.getByTestId('note-link-get-models')).toHaveText(getModelsPath());

  // Checks: the drawer opens here (no reload, the URL kept) with its Checks row in view.
  await expect(page.getByTestId('day-advanced-drawer')).toHaveCount(0);
  const before = page.url();
  await checks.click();
  await expect(page.getByTestId('day-advanced-drawer')).toBeVisible();
  await expect(page.getByTestId('day-options')).toBeInViewport();
  await expect(page.getByTestId('day-best-engine-per-pose')).toBeVisible();
  expect(page.url()).toBe(before);

  // Get models: Settings → ComfyUI → Models, on the Get models view.
  await card.getByTestId('note-link-get-models').click();
  await expect(page).toHaveURL(/\/settings\?tab=comfyui&section=model-assets&models=get$/);
  const view = page.getByRole('tablist', { name: 'Models view' });
  await expect(view).toBeVisible({ timeout: 30_000 });
  await expect(view.getByRole('tab', { selected: true })).toHaveText(/^Get models/);

  // Arriving with ?advanced=checks (the link from another page, the phone page): the drawer
  // opens at Checks, and the param is taken off so a reload doesn't reopen it.
  for (const path of ['/day', '/m/day']) {
    await seedShort(page);
    await gotoStable(page, `${path}?character=${LEAD_ID}&advanced=checks`);
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('day-advanced-drawer')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('day-options')).toBeInViewport();
    await expect(page).toHaveURL(new RegExp(`${path}\\?character=${LEAD_ID}$`));
  }
});
