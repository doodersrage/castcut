import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { ensureFilmWorkspace, ensureStudioWorkspace } from './helpers/gallery';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Gallery item 7 (2026-12-10): at Film level the Gallery hides its experiment tools — the
 * experiment group, the ⋯ menu's Studio tools, bulk new variation, Compare's tournament — unless
 * "Show experiment tools" is on, and a Compare winner is only marked. Studio is unchanged.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const PROMPT = 'e2e experiment tools: a lighthouse at dusk';
const entryOf = (id: string, seed: number, at: number) => ({
  id,
  promptId: `${id}-job`,
  prompt: PROMPT,
  model: 'qwen-image-2512',
  tool: 'prompt',
  comfyUrl: FAKE_COMFY_URL,
  status: 'completed',
  queuedAt: at,
  completedAt: at,
  queueParams: { seed },
  images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
});

async function seed(page: Page): Promise<void> {
  const now = Date.now();
  await page.addInitScript(items => {
    try {
      if (!window.sessionStorage.getItem('e2e-experiment-tools-gallery')) {
        window.sessionStorage.setItem('e2e-experiment-tools-gallery', '1');
        localStorage.setItem('comfyui-gallery-v1', JSON.stringify(items));
      }
    } catch {
      // ignore
    }
  }, [entryOf('e2e-exp-a', 11, now - 1000), entryOf('e2e-exp-b', 22, now - 2000)]);
}

/** A ⋯ menu item, counted even inside a closed group. */
const menuItem = (page: Page, name: string) =>
  page.getByRole('menuitem', { name, exact: true, includeHidden: true });

/**
 * The ⋯ menu's experiment tools that Castcut shows for the seeded picture (a completed image with a
 * prompt and a job id). Open in Variations, Image → Prompt, ControlNet, Background and Mesh / 3D are
 * also hidden at Film level, but they open Studio-only pages, so Castcut never shows them.
 */
const CARD_EXPERIMENT_ITEMS = [
  'Compose',
  'Re-edit · Compose (same stack)',
  'Re-edit · Refine (same stack)',
  'Re-edit · Inpaint (same stack)',
  'Restore the exact graph',
];

const card = (page: Page, id: string) => page.locator(`[data-gallery-entry="${id}"]`);

/** The ⋯ menu's items for a card, open (its groups stay closed: items are counted, not seen). */
async function openMenu(page: Page, id: string) {
  await card(page, id).hover();
  await card(page, id).getByTestId('gallery-card-menu').click();
}

async function selectBoth(page: Page): Promise<void> {
  for (const id of ['e2e-exp-a', 'e2e-exp-b']) {
    await card(page, id).hover();
    await card(page, id).getByRole('checkbox', { name: 'Select entry' }).check();
  }
}

/** The selection bar's Compare — Studio's experiment group has a Compare of its own. */
function selectionCompare(page: Page) {
  return page
    .getByRole('button', { name: 'Compare', exact: true })
    .and(page.locator('button:not([data-testid="gallery-experiment-group"] button)'));
}

test('Film level: experiment tools hidden, a Compare winner only marked; the switch brings them back', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await ensureFilmWorkspace(page);
  await seed(page);
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);

  // The pictures show, ungrouped.
  await expect(card(page, 'e2e-exp-a')).toBeVisible({ timeout: 20_000 });
  await expect(card(page, 'e2e-exp-b')).toBeVisible();
  await expect(page.getByTestId('gallery-experiment-group')).toHaveCount(0);
  const toggle = page.getByTestId('gallery-show-experiment-tools');
  await expect(toggle).not.toBeChecked();

  await openMenu(page, 'e2e-exp-a');
  await expect(menuItem(page, 'Remove from gallery')).toHaveCount(1);
  for (const name of CARD_EXPERIMENT_ITEMS) await expect(menuItem(page, name), name).toHaveCount(0);
  await page.keyboard.press('Escape');

  await selectBoth(page);
  await page.getByRole('button', { name: 'Queue', exact: true }).click();
  await expect(page.getByRole('button', { name: /Bulk new variation/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Seed experiment/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Queue', exact: true }).click();

  await selectionCompare(page).click();
  await expect(page.getByRole('button', { name: 'Pick winner' }).first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole('button', { name: 'ELO tournament' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Mutate' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Pick winner' }).first().click();
  await expect(page.getByText('Winner marked.')).toBeVisible();
  await expect(page).toHaveURL(/\/gallery/);
  await expect(page.getByRole('button', { name: 'Save winner as recipe' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close', exact: true }).first().click();

  // On: back as in Studio, and remembered on this device.
  await toggle.check();
  await expect(page.getByTestId('gallery-experiment-group')).toHaveCount(1);
  await openMenu(page, 'e2e-exp-a');
  await expect(menuItem(page, 'Compose')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.getByTestId('gallery-show-experiment-tools')).toBeChecked({ timeout: 20_000 });
});

test('Studio: no switch, and every experiment tool shows as before', async ({ page }) => {
  test.setTimeout(120_000);
  await ensureStudioWorkspace(page);
  await seed(page);
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);

  await expect(page.getByTestId('gallery-experiment-group')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByTestId('gallery-show-experiment-tools')).toHaveCount(0);
  await openMenu(page, 'e2e-exp-a');
  for (const name of CARD_EXPERIMENT_ITEMS) await expect(menuItem(page, name), name).toHaveCount(1);
  await page.keyboard.press('Escape');

  await selectBoth(page);
  await page.getByRole('button', { name: 'Queue', exact: true }).click();
  await expect(page.getByRole('button', { name: /Bulk new variation/ })).toHaveCount(1);
  await page.getByRole('button', { name: 'Queue', exact: true }).click();
  await selectionCompare(page).click();
  await expect(page.getByRole('button', { name: 'ELO tournament' })).toHaveCount(1, {
    timeout: 15_000,
  });
});
