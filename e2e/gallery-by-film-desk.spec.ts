import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { parseScript } from '../src/lib/script/parse';

/**
 * Gallery item 2, PR 3 (2026-12-11): the desk's By film view — Cast → script → scene → Shot →
 * takes, the kept take first with its clip, Shot and Script links, filters, a deleted script's
 * Shots under "No script", held takes as plain tiles, and Loose files.
 */

const CAST = 'e2e-by-film-cast';
const SCRIPT = 'e2e-by-film-script';
const SOURCE = 'INT. KITCHEN - MORNING\n\nShe pours coffee.\n\nEXT. STREET - DAY\n\nShe walks.';
const scenes = parseScript(SOURCE).scenes;
const KITCHEN = scenes[0].id;

const take = (id: string, at: number, extra: Record<string, unknown> = {}) => ({
  id,
  promptId: id,
  imageUrl: '/icon.svg?t=' + at,
  at,
  ...extra,
});
const shot = (id: string, name: string, extra: Record<string, unknown>) => ({
  id,
  castId: CAST,
  name,
  slot: { id: 'evening', label: 'Evening', location: 'cafe', line: '' },
  dayMood: 'everyday',
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});
const sceneRecords = [
  shot('shot-a', 'Wide in the kitchen', {
    fromScript: { scriptId: SCRIPT, sceneId: KITCHEN, shotId: 'planned-a' },
    takes: [
      take('t-kept', 1, { stars: 2, clipPromptId: 'clip-kept', clipUrl: '/icon.svg?clip' }),
      take('t-good', 2, { stars: 5 }),
      take('t-held', 3),
    ],
    keptTakeId: 't-kept',
  }),
  shot('shot-old', 'Left from an old script', {
    fromScript: { scriptId: 'e2e-deleted-script', sceneId: 'x', shotId: 'y' },
    takes: [take('t-old', 4)],
    keptTakeId: 't-old',
  }),
  shot('shot-hand', 'Made by hand', { takes: [take('t-hand', 5)], keptTakeId: 't-hand' }),
];
const script = {
  id: SCRIPT,
  castId: CAST,
  name: 'E2E Pilot',
  source: SOURCE,
  shots: [{ id: 'planned-a', sceneId: KITCHEN, madeSceneId: 'shot-a', purpose: 'action', framing: 'full', who: [], seconds: 3 }],
  createdAt: 1,
  updatedAt: 1,
};
const now = Date.now();
const entryOf = (id: string, at: number, extra: Record<string, unknown> = {}) => ({
  id,
  promptId: id,
  prompt: `e2e by film ${id}`,
  model: 'qwen-image-2512',
  tool: 'day',
  comfyUrl: FAKE_COMFY_URL,
  status: 'completed',
  queuedAt: at,
  completedAt: at,
  characterId: CAST,
  images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
  ...extra,
});
const entries = [
  entryOf('t-kept', now - 1000),
  entryOf('clip-kept', now - 900, { derivedKind: 'i2v' }),
  entryOf('t-good', now - 2000, { reviewRating: 5 }),
  entryOf('t-held', now - 3000, { adultCheck: { state: 'withheld', at: now } }),
  entryOf('t-old', now - 4000),
  entryOf('t-hand', now - 5000),
  entryOf('loose-1', now - 6000),
];

async function seed(page: Page): Promise<void> {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      tools: { scene: { isolateSubject: false, scenes: sceneRecords } },
      kv: { 'castcut-scene-scripts-v1': { version: 1, scripts: [script], removedAt: {} } },
    },
    { once: true }
  );
  await page.addInitScript(items => {
    try {
      if (!window.sessionStorage.getItem('e2e-by-film-desk-gallery')) {
        window.sessionStorage.setItem('e2e-by-film-desk-gallery', '1');
        localStorage.setItem('comfyui-gallery-v1', JSON.stringify(items));
      }
    } catch {
      // ignore
    }
  }, entries);
}

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

test.describe('desk Gallery: By film', () => {
  test.use({ viewport: { width: 1360, height: 900 } });

  test('script tree, scenes, Shots with the kept take and its clip, links, Gallery filters, no-script, held, loose', async ({
    page,
  }) => {
    await seed(page);
    await gotoStable(page, `/gallery?view=film&character=${CAST}`);
    await dismissBlockingOverlays(page);
    const root = page.getByTestId('gallery-by-film');
    await expect(root).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('gallery-view-switch').getByRole('button', { name: 'By film' })).toHaveAttribute('aria-pressed', 'true');

    const scene = root.getByTestId('by-film-scene').first();
    await expect(scene).toContainText('KITCHEN');
    const shotRow = root.getByTestId('by-film-shot').first();
    await expect(shotRow).toContainText('Wide in the kitchen');
    await expect(shotRow.getByTestId('by-film-take').first()).toContainText('Kept');
    // The clip sits beside the kept take.
    await expect(shotRow.getByTestId('by-film-clip')).toBeVisible();
    await expect(shotRow.getByTestId('by-film-held-take')).toHaveText('Held');
    await expect(shotRow.getByRole('link', { name: /Shot/ })).toHaveAttribute(
      'href',
      new RegExp(`/scene\\?character=${CAST}&scene=shot-a`)
    );
    await expect(scene.getByRole('link', { name: /Script/ })).toHaveAttribute(
      'href',
      new RegExp(`/script\\?character=${CAST}&script=${SCRIPT}`)
    );

    // A deleted script's Shot stays visible, labelled; so does a hand-made one.
    const noScript = root.getByTestId('by-film-no-script');
    await expect(noScript).toContainText('Left from an old script');
    await expect(noScript).toContainText('Script deleted');
    await expect(noScript).toContainText('Made by hand');
    await expect(root.getByTestId('by-film-loose')).toContainText('Loose files (1)');

    // The Gallery's own filter (4★+) applies: only the 5★ take shows, and the kept take says so.
    await gotoStable(page, `/gallery?view=film&character=${CAST}&minRating=4`);
    await dismissBlockingOverlays(page);
    await expect(root.getByTestId('by-film-shot').first()).toContainText('1 of 3 takes shown', { timeout: 60_000 });
    await expect(root.getByTestId('by-film-shot').first().getByTestId('by-film-kept-hidden')).toBeVisible();

    // Back to the grid keeps the filters.
    await page.getByTestId('gallery-view-switch').getByRole('button', { name: 'Grid' }).click();
    await expect(page).not.toHaveURL(/view=film/);
    await expect(page).toHaveURL(/minRating=4/);
  });
});
