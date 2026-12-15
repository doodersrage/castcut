import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { ensureStudioWorkspace } from './helpers/gallery';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { bestEngineSwitchPath } from '../src/lib/app/ui-labels';

/**
 * #336: a Gallery picture's queue notes (what the queue changed in its job's graph, #319) show
 * where one picture is looked at — the desk lightbox's Details and the phone's Selected panel —
 * through NoteText, so a setting path is a link. A picture without notes shows none. The entries
 * are seeded with their notes; no ComfyUI is reached.
 */

const LEFT_OUT = 'The room photo was left out: the edit model here reads 3 pictures.';
const HANDED_OFF = `Rendered on Rapid AIO, not Qwen-Image 2.1: “Pick the best engine per pose” hands this pose to Rapid. To change it, turn that off (Short or Shot page, ${bestEngineSwitchPath()}).`;

const NOTED = {
  id: 'e2e-queue-notes-entry',
  promptId: 'e2e-queue-notes-job',
  prompt: 'e2e queue notes noted still',
  model: 'qwen-image-edit-2511',
  tool: 'compose',
  comfyUrl: FAKE_COMFY_URL,
  status: 'completed',
  queuedAt: Date.now(),
  completedAt: Date.now(),
  images: [{ filename: 'e2e-queue-notes.png', subfolder: '', type: 'output' }],
  queueNotes: [LEFT_OUT, HANDED_OFF],
};
const PLAIN = {
  ...NOTED,
  id: 'e2e-queue-notes-plain',
  promptId: 'e2e-queue-notes-plain-job',
  prompt: 'e2e queue notes plain still',
  queuedAt: Date.now() - 1_000,
  completedAt: Date.now() - 1_000,
  images: [{ filename: 'e2e-queue-notes-plain.png', subfolder: '', type: 'output' }],
  queueNotes: undefined,
};

// Held by the adult-appearance gate: never shown, so neither are its notes.
const HELD_NOTE = 'e2e held picture note: the pose photo was left out.';
const HELD = {
  ...NOTED,
  id: 'e2e-queue-notes-held',
  promptId: 'e2e-queue-notes-held-job',
  prompt: 'e2e queue notes held still',
  queuedAt: Date.now() + 1_000,
  completedAt: Date.now() + 1_000,
  images: [{ filename: 'e2e-queue-notes-held.png', subfolder: '', type: 'output' }],
  adultCheck: { state: 'withheld', at: Date.now() },
  queueNotes: [HELD_NOTE],
};

async function seed(page: Page): Promise<void> {
  await page.addInitScript(
    items => {
      try {
        if (!window.sessionStorage.getItem('e2e-queue-notes-gallery')) {
          window.sessionStorage.setItem('e2e-queue-notes-gallery', '1');
          localStorage.setItem('comfyui-gallery-v1', JSON.stringify(items));
        }
      } catch {
        // ignore
      }
    },
    [NOTED, PLAIN, HELD]
  );
}

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

test('desk Gallery: the lightbox Details show the picture’s queue notes, with the Checks link', async ({
  page,
}) => {
  await ensureStudioWorkspace(page);
  await seed(page);
  await gotoStable(page, `/gallery?lightbox=${NOTED.id}`);
  await dismissBlockingOverlays(page);

  const lightbox = page.getByTestId('image-lightbox');
  await expect(lightbox).toBeVisible({ timeout: 15_000 });
  await lightbox.getByRole('button', { name: /Details/i }).click();
  const notes = lightbox.getByTestId('gallery-queue-notes');
  await expect(notes).toBeVisible({ timeout: 15_000 });
  await expect(notes.getByText('Notes', { exact: true })).toBeVisible();
  await expect(notes.getByTestId('gallery-queue-note')).toHaveText([LEFT_OUT, HANDED_OFF]);
  const checks = notes.getByTestId('note-link-advanced-checks');
  await expect(checks).toHaveText(bestEngineSwitchPath());
  // Off the drawer's pages, the link goes to the Short page's drawer at Checks.
  await expect(checks).toHaveAttribute('href', '/day?advanced=checks');

  // The other picture has no notes: nothing shows.
  await lightbox.getByRole('button', { name: 'Next image' }).click();
  await expect(lightbox.getByText(/Image 2 of 2/i)).toBeVisible();
  await expect(lightbox.getByTestId('gallery-queue-notes')).toHaveCount(0);
  await lightbox.getByRole('button', { name: 'Previous image' }).click();
  await expect(lightbox.getByText(/Image 1 of 2/i)).toBeVisible();

  // The link leaves the Gallery for the Short page.
  await lightbox.getByTestId('note-link-advanced-checks').click();
  await expect(page).toHaveURL(/\/day(?:\?|$)/, { timeout: 30_000 });
});

test('phone Gallery: the Selected panel shows the picture’s queue notes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  await gotoStable(page, '/m/gallery');
  await dismissBlockingOverlays(page);

  const notedTile = page.getByRole('button', { name: NOTED.prompt });
  const plainTile = page.getByRole('button', { name: PLAIN.prompt });
  await expect(notedTile).toHaveCount(1, { timeout: 30_000 });

  await notedTile.click();
  const notes = page.getByTestId('gallery-queue-notes');
  await expect(notes.getByTestId('gallery-queue-note')).toHaveText([LEFT_OUT, HANDED_OFF]);
  await expect(notes.getByTestId('note-link-advanced-checks')).toHaveAttribute(
    'href',
    '/day?advanced=checks'
  );

  // The link leaves the Gallery for the Short page.
  await plainTile.click();
  await expect(page.getByTestId('gallery-queue-notes')).toHaveCount(0);
  await notedTile.click();
  await page.getByTestId('note-link-advanced-checks').click();
  await expect(page).toHaveURL(/\/day(?:\?|$)/, { timeout: 30_000 });
});

test('a picture the adult-appearance gate holds shows nowhere, nor do its notes', async ({
  page,
}) => {
  await ensureStudioWorkspace(page);
  await seed(page);
  await gotoStable(page, `/gallery?lightbox=${HELD.id}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByRole('article').filter({ hasText: NOTED.prompt })).toHaveCount(1, {
    timeout: 15_000,
  });
  // The deep link doesn't open it (no viewer, or one on another picture).
  const lightbox = page.getByTestId('image-lightbox');
  if (await lightbox.count()) {
    await expect(lightbox.getByText(HELD.prompt)).toHaveCount(0);
  }
  await expect(page.getByText(HELD.prompt)).toHaveCount(0);
  await expect(page.getByText(HELD_NOTE)).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await gotoStable(page, '/m/gallery');
  await dismissBlockingOverlays(page);
  await expect(page.getByRole('button', { name: NOTED.prompt })).toHaveCount(1, {
    timeout: 30_000,
  });
  await expect(page.getByRole('button', { name: HELD.prompt })).toHaveCount(0);
  await expect(page.getByText(HELD_NOTE)).toHaveCount(0);
});
