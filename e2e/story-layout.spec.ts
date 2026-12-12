import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { openStoryOptions } from './helpers/story';
import { NORA, SETTINGS } from './helpers/demo-install';

/**
 * Story (2026-11-05): the Cast as a chip with its sheet, one composer (progress, Roll, Still or
 * Still + clip, the cut), the filmstrip's quick actions, keys.
 *
 * The slim pinned panel (owner's UI brief, 2026-12-11, item 1; lib/play/story-panel.ts): the
 * panel holds only the progress, the roll, the write-in box and Undo last scene; Each scene
 * makes, Story settings, Download, Save poster and Start the story over are behind one Story
 * options control; the newest scene's whole picture shows above the panel as the page opens, at
 * 1440×900 and 1280×720; earlier scenes are a small strip above it.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-story-layout';
const still = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';

async function seed(page: Page, story: Array<Record<string, unknown>>) {
  await page.addInitScript(castId => {
    window.localStorage.setItem(
      'comfy-prompt-characters-v1',
      JSON.stringify({
        version: 1,
        characters: [{ id: castId, name: 'Lio', version: 1, updatedAt: Date.now() }],
        removedIds: [],
      })
    );
    window.localStorage.setItem(
      'comfy-play-metrics-v1',
      JSON.stringify({ version: 1, firstFilmCutAt: Date.now() })
    );
  }, CAST);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Lio', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      roleplay: {
        activeSessionId: `cast-${CAST}`,
        characterName: 'Lio',
        bio: { name: 'Lio', look: 'yellow raincoat', personality: 'curious' },
        story,
      },
    },
  });
}

const beat = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  at: Date.now(),
  kind: 'plot',
  title,
  blurb: `${title}.`,
  stillStatus: 'completed',
  imageUrl: still,
  ...extra,
});

test('the composer: progress, one Roll, Still or Still + clip, the cut', async ({ page }) => {
  await seed(page, [beat('b1', 'The letter'), beat('b2', 'The station')]);
  await gotoStable(page, `/story?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const picker = page.getByTestId('story-beat-picker');
  await expect(picker).toBeVisible({ timeout: 30_000 });
  await expect(picker.getByTestId('story-progress')).toContainText('Scene 3 of 10');
  await expect(page.getByTestId('story-roll-scenes')).toHaveCount(1);
  // The cut is by the title, out of the pinned panel (and only once).
  await expect(page.getByTestId('story-open-cut')).toHaveCount(1);
  await expect(picker.getByTestId('story-open-cut')).toHaveCount(0);
  await expect(page.getByTestId('story-open-cut')).toBeVisible();
  // Still or Still + clip, and the manual-queue choice, are behind Story options.
  await expect(picker.getByRole('button', { name: 'Still + clip', exact: true })).toHaveCount(0);
  await openStoryOptions(page);
  await expect(picker.getByRole('button', { name: 'Still + clip', exact: true })).toBeVisible();
  await picker.getByTestId('story-settings').locator('summary').click();
  await expect(picker.getByTestId('story-manual-queue')).toBeVisible();
});

test('the Cast chip opens who, the photo and the outfit in a sheet', async ({ page }) => {
  await seed(page, [beat('b1', 'The letter')]);
  await gotoStable(page, `/story?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const chip = page.getByTestId('story-cast-chip');
  await expect(chip).toContainText('Lio', { timeout: 30_000 });
  await expect(page.getByTestId('story-wardrobe')).toHaveCount(0);
  await chip.click();
  const sheet = page.getByTestId('story-cast-sheet');
  await expect(sheet.getByTestId('story-wardrobe')).toBeVisible();
});

test('filmstrip: quick actions on a scene; ← → step through the scenes', async ({ page }) => {
  await seed(page, [beat('b1', 'The letter'), beat('b2', 'The station'), beat('b3', 'The pier')]);
  await gotoStable(page, `/story?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const thumbs = page.getByTestId('story-stage-thumb');
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  await expect(thumbs.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await thumbs.nth(0).hover();
  await expect(page.getByTestId('story-stage-thumb-redo').first()).toBeVisible();
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ArrowLeft');
  await expect(thumbs.nth(1)).toHaveAttribute('aria-pressed', 'true');
});

test('Outline: scenes with screen time and acts; Branch from here keeps scenes up to it', async ({
  page,
}) => {
  await seed(page, [
    beat('a', 'Harbour'),
    beat('b', 'Market'),
    beat('c', 'Lighthouse'),
    beat('d', 'Storm'),
  ]);
  await gotoStable(page, `/story?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('story-outline-open').click();
  const outline = page.getByTestId('story-outline');
  await expect(outline.getByTestId('story-outline-scenes').locator('li')).toHaveCount(4);
  await expect(outline.getByTestId('story-outline-act-1')).toBeVisible();
  await expect(outline.getByTestId('story-outline-act-3')).toBeVisible();
  await outline.getByTestId('story-outline-branch-1').click();
  await outline.getByTestId('story-outline-branch-confirm-1').click();
  // The new version carries on from scene 2: two scenes in the reel.
  await page.getByTestId('story-outline-open').click();
  await expect(page.getByTestId('story-outline-scenes').locator('li')).toHaveCount(2);
});

// ─── The slim pinned panel (owner's UI brief, 2026-12-11) ───────────────────────────────────

/** The demo install's Story (three scenes with pictures), read-only: every API write is refused. */
async function openDemoStory(page: Page, path: string): Promise<void> {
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
  await page.route('**/api/**', route =>
    route.request().method() === 'GET'
      ? route.fallback()
      : route.fulfill({ status: 503, json: { error: 'Read-only in this spec.' } })
  );
  await isolateServerStorage(page);
  await page.goto('/manifest.json');
  await seedSettingsCacheOnNextLoad(page, SETTINGS);
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await dismissBlockingOverlays(page);
  await page.getByTestId('story-reel').first().waitFor({ state: 'attached', timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
}

/** What a person can use in the pinned panel, outside Story options: one name each. */
async function panelControls(page: Page): Promise<string[]> {
  return page.getByTestId('story-beat-picker').evaluate(panel => {
    const options = panel.querySelector('[data-testid="story-options"]');
    const shown = (el: Element) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && !el.closest('details:not([open]) > :not(summary)');
    };
    return [
      ...panel.querySelectorAll('button, a[href], input, textarea, select, summary'),
    ]
      .filter(el => !(options && options.contains(el)) && shown(el))
      .map(
        el =>
          el.getAttribute('data-testid') ||
          el.closest('[data-testid]')?.getAttribute('data-testid') ||
          el.tagName
      );
  });
}

test.describe('the slim pinned panel', () => {
  test('the panel holds only progress, the roll, the write-in box and Undo', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDemoStory(page, `/story?character=${NORA}`);
    const picker = page.getByTestId('story-beat-picker');
    await expect(picker.getByTestId('story-progress')).toBeVisible();
    await expect(picker.getByTestId('story-roll-scenes')).toBeVisible();
    await expect(picker.getByTestId('story-own-scene')).toBeVisible();
    await expect(picker.getByTestId('story-undo-scene')).toBeVisible();
    // Folded: nothing of the options shows, and the one control says so.
    const toggle = picker.getByTestId('story-options-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('story-options')).toHaveCount(0);
    expect((await panelControls(page)).sort()).toEqual(
      ['story-options-toggle', 'story-own-scene', 'story-roll-scenes', 'story-undo-scene'].sort()
    );
    for (const moved of ['story-settings', 'story-start-over', 'roleplay-save-poster']) {
      await expect(page.getByTestId(moved)).toHaveCount(0);
    }
    await expect(page.getByRole('button', { name: /Download story/ })).toHaveCount(0);
  });

  test('Story options holds the five, from the keyboard; Start over still asks, naming what goes', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDemoStory(page, `/story?character=${NORA}`);
    const toggle = page.getByTestId('story-options-toggle');
    // A disclosure: Enter opens it (retried: a key press before hydration is lost).
    await expect(async () => {
      await toggle.focus();
      await page.keyboard.press('Enter');
      await expect(toggle).toHaveAttribute('aria-expanded', 'true', { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    const options = page.getByTestId('story-options');
    await expect(options).toBeVisible();
    expect(await toggle.getAttribute('aria-controls')).toBe(await options.getAttribute('id'));
    await expect(options).toHaveAttribute('role', 'region');
    await expect(options.getByTestId('story-scene-output')).toContainText('Each scene makes');
    await expect(options.getByTestId('story-settings')).toBeVisible();
    await expect(options.getByRole('button', { name: /Download story/ })).toBeVisible();
    await expect(options.getByTestId('roleplay-save-poster')).toBeVisible();
    const startOver = options.getByTestId('story-start-over');
    await expect(startOver).toBeVisible();
    // Not beside Undo in its style: Undo stays in the panel's row, start over is in the options.
    await expect(page.getByTestId('story-panel-row').getByTestId('story-start-over')).toHaveCount(0);
    // It still asks first, and the question names what goes.
    await startOver.click();
    const dialog = page.getByTestId('story-start-over-dialog');
    await expect(dialog).toContainText('This clears 3 scenes from the reel');
    await expect(dialog).toContainText('Stills and clips stay in the Gallery');
    await dialog.getByTestId('story-start-over-cancel').click();
    await expect(dialog).toHaveCount(0);
    // Escape folds the options and puts focus back on the control.
    await options.getByTestId('story-scene-output').getByRole('button').first().focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('story-options')).toHaveCount(0);
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  for (const size of [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
  ]) {
    test(`at ${size.width}×${size.height}: the newest picture is whole above the panel; the strip reaches an earlier scene`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(size);
      await openDemoStory(page, `/story?character=${NORA}`);
      const stage = page.getByTestId('story-stage');
      const frame = stage.getByRole('button', { name: /full size$/ }).first();
      await frame.waitFor({ timeout: 60_000 });
      const picker = page.getByTestId('story-beat-picker');
      // As the page opens, without scrolling: the picture box is inside the screen, below the
      // header and wholly above the pinned panel. (Polled: the panel's height is measured.)
      await expect
        .poll(
          async () => {
            const [box, panel, scrollY] = await Promise.all([
              frame.boundingBox(),
              picker.boundingBox(),
              page.evaluate(() => window.scrollY),
            ]);
            if (!box || !panel) return 'not laid out';
            const header = await page.evaluate(
              () => parseFloat(getComputedStyle(document.documentElement).fontSize) * 4.35
            );
            if (scrollY !== 0) return `scrolled ${scrollY}`;
            if (box.y < header - 1) return `top ${box.y} under the header ${header}`;
            if (box.y + box.height > panel.y + 1)
              return `bottom ${box.y + box.height} under the panel at ${panel.y}`;
            if (panel.y + panel.height > size.height + 1) return 'panel not pinned on screen';
            return 'whole';
          },
          { timeout: 15_000 }
        )
        .toBe('whole');
      // The newest scene is on the stage, its shape kept (4:5).
      const box = (await frame.boundingBox())!;
      expect(Math.abs(box.width / box.height - 0.8)).toBeLessThan(0.02);
      const thumbs = page.getByTestId('story-stage-thumb');
      await expect(thumbs).toHaveCount(3);
      await expect(thumbs.nth(2)).toHaveAttribute('aria-pressed', 'true');
      // The strip is on screen and clear of the panel, without scrolling…
      const first = (await thumbs.nth(0).boundingBox())!;
      const panel = (await picker.boundingBox())!;
      expect(first.y).toBeGreaterThanOrEqual(0);
      expect(first.y + first.height).toBeLessThanOrEqual(panel.y + 1);
      // …and puts an earlier scene on the stage.
      await thumbs.nth(0).click();
      await expect(thumbs.nth(0)).toHaveAttribute('aria-pressed', 'true');
      await expect(stage.getByTestId('story-beat-card')).toContainText('The notebook');
    });
  }

  test('phone: as slim, with the same Story options control', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openDemoStory(page, `/m/story?character=${NORA}`);
    const picker = page.getByTestId('story-beat-picker');
    await expect(picker.getByTestId('story-roll-scenes')).toBeVisible({ timeout: 30_000 });
    await expect(picker.getByTestId('story-undo-scene')).toBeVisible();
    expect((await panelControls(page)).sort()).toEqual(
      ['story-options-toggle', 'story-own-scene', 'story-roll-scenes', 'story-undo-scene'].sort()
    );
    await expect(page.getByTestId('mobile-story-settings')).toHaveCount(0);
    await expect(page.getByTestId('story-start-over')).toHaveCount(0);
    const options = await openStoryOptions(page);
    await expect(options.getByTestId('story-scene-output')).toBeVisible();
    await expect(options.getByTestId('mobile-story-settings')).toBeVisible();
    await expect(options.getByTestId('story-start-over')).toBeVisible();
  });
});
