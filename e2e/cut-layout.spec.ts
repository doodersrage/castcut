import { expect, test, type Page } from '@playwright/test';
import { NORA, SETTINGS } from './helpers/demo-install';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { routeFetchRead } from './helpers/read-retry';
import { isolateServerStorage } from './helpers/storage';

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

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
    const response = await routeFetchRead(route);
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

/** Bottom edge (px from the top of the screen) of the first element with this testid. */
async function bottomOf(page: Page, testId: string): Promise<number> {
  const box = await page.getByTestId(testId).first().boundingBox();
  expect(box, testId).not.toBeNull();
  return box!.y + box!.height;
}

test('at 1440x900: a monitor about 300 px tall, with the filmstrip and the Sound lane on screen', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCut(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  const picture = await page.getByTestId('cut-preview-canvas').boundingBox();
  expect(picture!.height).toBeGreaterThanOrEqual(285);
  // One combined Sound lane by default, under the filmstrip.
  await expect(page.getByTestId('cut-sound-lane')).toHaveAttribute('data-combined', 'true');
  expect(await bottomOf(page, 'cut-sound-lane')).toBeLessThanOrEqual(900);
  expect(await bottomOf(page, 'cut-timeline-ruler')).toBeLessThanOrEqual(900);
});

test('at 1280x720: the monitor keeps a workable height (about 220 px) and is all on screen', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openCut(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  const picture = await page.getByTestId('cut-preview-canvas').boundingBox();
  expect(picture!.height).toBeGreaterThanOrEqual(215);
  expect(picture!.y + picture!.height).toBeLessThanOrEqual(720);
});

test('the Sound lane opens into the five lanes, and the choice is kept on this device', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCut(page);
  const toggle = page.getByTestId('cut-sound-lanes-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(page.getByTestId('cut-track-music')).toBeVisible();
  await expect(page.getByTestId('cut-track-effects')).toBeVisible();
  await expect(page.getByTestId('cut-sound-lane')).not.toHaveAttribute('data-combined', 'true');
  // Kept across a reload.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('cut-track-music')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('cut-sound-lanes-toggle').click();
  await expect(page.getByTestId('cut-sound-lane')).toHaveAttribute('data-combined', 'true');
});

test('the divider under the monitor: keyboard sets its height, kept on this device; Enter resets it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCut(page);
  const canvas = page.getByTestId('cut-preview-canvas');
  const divider = page.getByTestId('cut-monitor-divider');
  await expect(divider).toHaveAttribute('role', 'separator');
  const before = (await canvas.boundingBox())!.height;
  await divider.focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  await expect.poll(async () => Math.round((await canvas.boundingBox())!.height)).toBe(
    Math.round(before) - 80
  );
  const set = Number(await divider.getAttribute('aria-valuenow'));
  expect(set).toBe(Math.round(before) - 80);
  // Kept across a reload.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect
    .poll(async () => Math.round((await page.getByTestId('cut-preview-canvas').boundingBox())?.height ?? 0), {
      timeout: 60_000,
    })
    .toBe(set);
  // Enter: back to the default.
  await page.getByTestId('cut-monitor-divider').focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => Math.round((await page.getByTestId('cut-preview-canvas').boundingBox())!.height))
    .toBe(Math.round(before));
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
