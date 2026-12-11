import { expect, test, type Page } from '@playwright/test';
import { NORA, SETTINGS } from './helpers/demo-install';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Cut's layout (owner brief item 2, 2026-12-11), on the demo install (Short + Story mixed, as the
 * README picture): the timeline shows without scrolling on a 1440x900 screen, the panel tabs sit
 * on one row, and the timeline can show the shot list in place of the filmstrip and back.
 */

async function openCut(page: Page): Promise<void> {
  const baseURL = test.info().project.use.baseURL ?? 'http://127.0.0.1:47832';
  await page
    .context()
    .addCookies([{ name: 'comfy-workspace-mode-v1', value: 'play', url: new URL(baseURL).origin }]);
  await page.addInitScript(characterId => {
    try {
      localStorage.setItem('comfy-workspace-mode-v1', 'play');
      localStorage.setItem('comfy-workspace-mode-chosen-v1', '1');
      localStorage.setItem(
        'comfy-play-metrics-v1',
        JSON.stringify({ version: 1, firstFilmCutAt: Date.now() })
      );
      sessionStorage.setItem(
        'play-campaign-v1',
        JSON.stringify({ version: 1, characterId, stepIndex: 3, updatedAt: Date.now() })
      );
    } catch {
      /* storage unavailable */
    }
  }, NORA);
  await isolateServerStorage(page);
  // A test server has no ComfyUI or LLM: its "offline" banners would push the page down. Read as a
  // ready install, as the README pictures are taken (scripts/screenshots.mts --ready).
  await page.route('**/api/health', async route => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, Record<string, unknown> | undefined>;
    for (const key of ['comfyui', 'llm'] as const) {
      if (body[key]) body[key] = { ...body[key], ok: true, error: undefined };
    }
    await route.fulfill({ response, json: body });
  });
  await page.goto('/manifest.json');
  await seedSettingsCacheOnNextLoad(page, SETTINGS);
  await page.goto(`/cut?from=day&character=${NORA}`, { waitUntil: 'domcontentloaded' });
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-shot-list').waitFor({ timeout: 60_000 });
  await page.getByTestId('cut-timeline').waitFor({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
}

test('at 1440x900 the filmstrip and the Narration and Music lanes show without scrolling', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCut(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  // The owner's brief: the timeline as a filmstrip with the Lines (Narration) and Music lanes.
  for (const testId of ['cut-timeline-ruler', 'cut-track-clips', 'cut-track-narration', 'cut-track-music']) {
    const box = await page.getByTestId(testId).first().boundingBox();
    expect(box, testId).not.toBeNull();
    expect(box!.y + box!.height, testId).toBeLessThanOrEqual(900);
  }
});

test('on a taller desk (1440x1080) the whole timeline shows without scrolling', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1080 });
  await openCut(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  const box = await page.getByTestId('cut-timeline').boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(1080);
});

test('the panel tabs sit on one row', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCut(page);
  const tops = await page
    .getByTestId('cut-inspector')
    .locator('[role="tab"]')
    .evaluateAll(tabs => tabs.map(tab => Math.round(tab.getBoundingClientRect().top)));
  expect(tops.length).toBeGreaterThanOrEqual(6);
  expect(new Set(tops).size).toBe(1);
  // The last tab can be reached: picking it scrolls it into view.
  const notes = page.getByTestId('cut-tab-notes');
  await notes.click();
  await expect(notes).toHaveAttribute('aria-selected', 'true');
  await expect(notes).toBeInViewport();
});

test('the timeline shows the shot list in place of the filmstrip, and back', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCut(page);
  const section = page.getByTestId('cut-timeline-section');
  await expect(section.getByTestId('cut-timeline')).toBeVisible();
  await page.getByTestId('cut-timeline-view-list').click();
  // One list, now under the monitor; the Shots tab says where it went.
  await expect(section.getByTestId('cut-shot-list')).toBeVisible();
  await expect(page.getByTestId('cut-shot-list')).toHaveCount(1);
  await expect(section.getByTestId('cut-timeline')).toHaveCount(0);
  await expect(page.getByTestId('cut-shot-list-moved')).toBeVisible();
  await page.getByTestId('cut-shot-list-show-filmstrip').click();
  await expect(section.getByTestId('cut-timeline')).toBeVisible();
  await expect(page.getByTestId('cut-shots').getByTestId('cut-shot-list')).toBeVisible();
});
