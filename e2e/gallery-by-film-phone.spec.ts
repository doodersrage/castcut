import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { parseScript } from '../src/lib/script/parse';

/**
 * Gallery item 2, PR 2 (2026-12-11): the phone's By film view — Cast → script → scene → Shot →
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
  entryOf('t-good', now - 2000),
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
      if (!window.sessionStorage.getItem('e2e-by-film-gallery')) {
        window.sessionStorage.setItem('e2e-by-film-gallery', '1');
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

test.describe('phone Gallery: By film', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('film → scene → Shot, kept first with its clip, links, filters, no-script, held, loose', async ({
    page,
  }) => {
    await seed(page);
    await gotoStable(page, `/m/gallery?view=film&character=${CAST}`);
    await dismissBlockingOverlays(page);
    const root = page.getByTestId('mobile-gallery-by-film');
    await expect(root).toBeVisible({ timeout: 60_000 });
    await expect(root.getByRole('link', { name: 'By film' })).toHaveAttribute('aria-current', 'page');

    // The script's scenes, closed; opening one shows its Shot with the kept take first.
    const scene = root.getByTestId('by-film-scene').first();
    await expect(scene).toContainText('KITCHEN');
    await scene.getByRole('button', { name: /KITCHEN/ }).click();
    const shotRow = root.getByTestId('by-film-shot').first();
    await expect(shotRow).toContainText('Wide in the kitchen');
    await expect(shotRow.getByTestId('by-film-take').first()).toContainText('Kept');
    await expect(shotRow.getByRole('button', { name: /Clip/ }).first()).toBeVisible();
    // A held take is a plain tile: no picture, no words.
    await expect(shotRow.getByTestId('by-film-held-take')).toHaveText('Held');
    // The links.
    await expect(shotRow.getByRole('link', { name: /Shot/ })).toHaveAttribute(
      'href',
      new RegExp(`/m/scene\\?character=${CAST}&scene=shot-a`)
    );
    await expect(scene.getByRole('link', { name: /Script/ })).toHaveAttribute(
      'href',
      new RegExp(`/m/scene\\?character=${CAST}&script=${SCRIPT}#scene-scripts`)
    );

    // Filters: 4★+ leaves the 5★ take, and says the kept take is hidden.
    await root.getByRole('button', { name: '4★+' }).click();
    await expect(shotRow).toContainText('1 of 3 takes shown');
    await expect(root.getByTestId('by-film-kept-hidden')).toBeVisible();
    await root.getByRole('button', { name: 'Clear filters' }).click();

    // A deleted script's Shot stays visible under No script, labelled.
    await root.getByRole('button', { name: /No script/ }).click();
    await expect(root.getByTestId('by-film-no-script')).toContainText('Left from an old script');
    await expect(root.getByTestId('by-film-no-script')).toContainText('Script deleted');
    await expect(root.getByTestId('by-film-no-script')).toContainText('Made by hand');

    // Loose files: the one picture no Shot claims.
    await root.getByRole('button', { name: /Loose files \(1\)/ }).click();
    await expect(root.getByTestId('by-film-loose').locator('img')).toHaveCount(1);

    // 44 px targets for the controls this view adds.
    const small = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="mobile-gallery-by-film"] button, [data-testid="mobile-gallery-by-film"] a')]
        .filter(el => {
          const box = el.getBoundingClientRect();
          return box.width > 0 && box.height > 0 && box.height < 44;
        })
        .map(el => `${(el.textContent || '').trim().slice(0, 20)} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)} ${el.outerHTML.slice(0, 120)}`)
    );
    expect(small, small.join(' | ')).toEqual([]);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('with no Shots it says so and points to Stills', async ({ page }) => {
    await seedSettingsCacheOnNextLoad(page, { shared: {}, tools: {} }, { once: true });
    await gotoStable(page, '/m/gallery?view=film');
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('by-film-empty')).toContainText('No Shots yet', { timeout: 60_000 });
  });
});
