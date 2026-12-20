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
async function openDemoStory(
  page: Page,
  path: string,
  settings: typeof SETTINGS = SETTINGS
): Promise<void> {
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
  await seedSettingsCacheOnNextLoad(page, settings);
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
    // Not beside Undo: the options are a menu over the page, start over on a row below Undo's.
    const undoBox = await page.getByTestId('story-undo-scene').boundingBox();
    const startOverBox = await startOver.boundingBox();
    expect(Math.abs((startOverBox?.y ?? 0) - (undoBox?.y ?? 0))).toBeGreaterThan(20);
    // Tab from the button goes into the menu.
    await toggle.focus();
    await page.keyboard.press('Tab');
    expect(await options.evaluate(node => node.contains(document.activeElement))).toBe(true);
    // It still asks first, and the question names what goes. The menu closes for it.
    await startOver.click();
    const dialog = page.getByTestId('story-start-over-dialog');
    await expect(dialog).toContainText('This clears 3 scenes from the reel');
    await expect(dialog).toContainText('Stills and clips stay in the Gallery');
    await expect(page.getByTestId('story-options')).toHaveCount(0);
    await dialog.getByTestId('story-start-over-cancel').click();
    await expect(dialog).toHaveCount(0);
    await openStoryOptions(page);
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

  for (const size of [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
  ]) {
    test(`at ${size.width}×${size.height}: opening Story options leaves the picture its size`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(size);
      await openDemoStory(page, `/story?character=${NORA}`);
      const frame = page
        .getByTestId('story-stage')
        .getByRole('button', { name: /full size$/ })
        .first();
      await frame.waitFor({ timeout: 60_000 });
      const width = async () => Math.round((await frame.boundingBox())?.width ?? 0);
      // Settled: the panel's closed height is measured after the first paint, and what sits
      // above the stage can still move it for a moment, so wait for one steady half second.
      await expect(page.getByTestId('story-stage').locator('ol[style*="--story-panel-rest"]')).toHaveCount(1);
      let closed = 0;
      await expect
        .poll(
          async () => {
            const now = await width();
            const same = now > 0 && now === closed;
            closed = now;
            return same;
          },
          { intervals: [500] },
        )
        .toBe(true);
      await openStoryOptions(page);
      // The options are a menu; they don't squeeze the picture (it was 6rem at 1280×720).
      await page.waitForTimeout(500);
      expect(Math.abs((await width()) - closed)).toBeLessThanOrEqual(1);
      // A compact menu sized to its rows, anchored to its button: it sits just above the button,
      // ends at its right edge, is far from the page's width, and covers little of the picture.
      const menu = await page.getByTestId('story-options').boundingBox();
      const button = await page.getByTestId('story-options-toggle').boundingBox();
      const picture = await frame.boundingBox();
      if (!menu || !button || !picture) throw new Error('no box');
      expect(menu.width).toBeLessThanOrEqual(24 * 16 + 1);
      expect(menu.height).toBeLessThan(size.height / 2);
      expect(menu.y + menu.height).toBeLessThanOrEqual(button.y + 1);
      expect(button.y - (menu.y + menu.height)).toBeLessThan(20);
      expect(Math.abs(menu.x + menu.width - (button.x + button.width))).toBeLessThanOrEqual(2);
      const overlapWidth = Math.max(
        0,
        Math.min(menu.x + menu.width, picture.x + picture.width) - Math.max(menu.x, picture.x)
      );
      const overlapHeight = Math.max(
        0,
        Math.min(menu.y + menu.height, picture.y + picture.height) - Math.max(menu.y, picture.y)
      );
      expect((overlapWidth * overlapHeight) / (picture.width * picture.height)).toBeLessThan(0.1);
      // Escape closes it and puts focus back on the button.
      await page.getByTestId('story-options').getByRole('button').first().focus();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('story-options')).toHaveCount(0);
      await expect(page.getByTestId('story-options-toggle')).toBeFocused();
      await openStoryOptions(page);
      await page.getByTestId('story-options-toggle').click();
      await expect(page.getByTestId('story-options')).toHaveCount(0);
      expect(Math.abs((await width()) - closed)).toBeLessThanOrEqual(1);
    });
  }

  test('desk: Escape closes Story options with focus still on its button', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDemoStory(page, `/story?character=${NORA}`);
    const toggle = page.getByTestId('story-options-toggle');
    // Opened with the mouse: focus stays on the button, not in the menu.
    await expect(async () => {
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true', { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await expect(page.getByTestId('story-options')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('story-options')).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
  });

  for (const surface of ['desk', 'phone'] as const) {
    test(`${surface}: once the ending is picked, a line under the picture offers Download and Start over`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const ended = JSON.parse(JSON.stringify(SETTINGS)) as typeof SETTINGS;
      (ended.tools.roleplay.story as Array<Record<string, unknown>>).push({
        id: 'demo-beat-end',
        at: Date.now() - 1000,
        kind: 'ending',
        title: 'The rooftop',
        blurb: 'She closes the notebook on the roof as the city lights come on.',
        stillStatus: 'completed',
        imageUrl: '/samples/day-night.webp',
      });
      const desk = surface === 'desk';
      await page.setViewportSize(desk ? { width: 1440, height: 900 } : { width: 390, height: 844 });
      await openDemoStory(page, desk ? `/story?character=${NORA}` : `/m/story?character=${NORA}`, ended);
      // The finished story is on the page (four scenes in the strip), no roll at the end, and
      // Story options stays closed: it never opens by itself. Checked before anything else.
      await expect(page.getByTestId('story-stage-thumb')).toHaveCount(4, { timeout: 30_000 });
      await expect(page.getByTestId('story-roll-scenes')).toHaveCount(0);
      await expect(page.getByTestId('story-options-toggle')).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByTestId('story-options')).toHaveCount(0);
      const line = page.getByTestId('story-end-line');
      await expect(line).toBeVisible({ timeout: 30_000 });
      await expect(line).toContainText('Story finished');
      // Under the picture.
      const picture = await page
        .getByTestId('story-stage')
        .getByRole('button', { name: /full size$/ })
        .first()
        .boundingBox();
      const lineBox = await line.boundingBox();
      expect((lineBox?.y ?? 0) + 1).toBeGreaterThanOrEqual((picture?.y ?? 0) + (picture?.height ?? 0));
      const startOver = line.getByTestId('story-end-start-over');
      if (desk) {
        // Whole above the pinned panel at load, with the picture.
        const panel = await page.getByTestId('story-beat-picker').boundingBox();
        expect((lineBox?.y ?? 0) + (lineBox?.height ?? 0)).toBeLessThanOrEqual((panel?.y ?? 0) + 1);
        // Download and Start over look alike: same size, weight and height (Start over in red).
        const look = (testId: string) =>
          line.getByTestId(testId).evaluate(el => {
            const style = getComputedStyle(el);
            return [style.fontSize, style.fontWeight, Math.round(el.getBoundingClientRect().height)];
          });
        expect(await look('story-end-download')).toEqual(await look('story-end-start-over'));
        // Download does what Story options' Download does: the story's zip.
        const download = page.waitForEvent('download', { timeout: 60_000 });
        await line.getByTestId('story-end-download').click();
        expect((await download).suggestedFilename()).toMatch(/^roleplay-.*\.zip$/);
      } else {
        // Phone Story has no Download (it never had one); 44 px targets. The end hint says
        // what the phone offers.
        await expect(line.getByTestId('story-end-download')).toHaveCount(0);
        await expect(page.getByTestId('story-progress-hint')).toHaveText(
          'This episode is over. Open Cut to make it a film, or start the story over.'
        );
        const box = await startOver.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      // Start over is the same question: it asks first. Reached from the keyboard.
      await startOver.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByTestId('story-start-over-dialog');
      await expect(dialog).toContainText('This clears 4 scenes from the reel');
      await dialog.getByTestId('story-start-over-cancel').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('story-end-line')).toBeVisible();
      // Not beside Undo: Undo is in the pinned panel, the line is under the picture.
      await expect(page.getByTestId('story-beat-picker').getByTestId('story-end-start-over')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^Restart story$/ })).toHaveCount(0);
      // Story options still has Download and Start over: the menu is unchanged.
      const options = await openStoryOptions(page);
      if (desk) await expect(options.getByRole('button', { name: /Download story/ })).toBeVisible();
      await expect(options.getByTestId('story-start-over')).toHaveCount(1);
    });
  }
});

// Story's "Share cut" only ever shared the old Story cut, so it only said "Cut a film first";
// it is gone. Sharing a film is on Cast → Films → "Share for review".
test('desk Story: no Share cut after Save poster', async ({ page }) => {
  await seed(page, [beat('b1', 'The letter'), beat('b2', 'The station')]);
  await gotoStable(page, `/story?character=${CAST}`);
  await dismissBlockingOverlays(page);
  // Save poster is in Story options (the slim pinned panel).
  await openStoryOptions(page);
  const poster = page.getByTestId('roleplay-save-poster');
  await expect(poster).toBeEnabled({ timeout: 30_000 });
  await poster.click();
  await expect(page.getByText(/(Saved|Downloaded) .+\(\d+×\d+\)/)).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId('story-open-cut')).toBeVisible();
  await expect(page.getByTestId('roleplay-share-cut')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Share cut' })).toHaveCount(0);
  await expectNoStoryCastLinks(page);
});

test('phone Story: no Share cut in the Film card', async ({ page }) => {
  await seed(page, [beat('b1', 'The letter'), beat('b2', 'The station')]);
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoStable(page, `/m/story?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('mobile-play-cut')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('roleplay-share-cut')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Share cut' })).toHaveCount(0);
  await expectNoStoryCastLinks(page);
});

// Story's "Save to Cast", "Open on Cast", "Open in Gallery" and "Same look, new short" only showed
// after Story's own cut, which is gone (Cut cuts the film). Story saves its lead to Cast by itself,
// desk and phone; "Same look, new short" stays on Cast → Films, the Film page and the reminder.
async function expectNoStoryCastLinks(page: Page) {
  for (const id of [
    'roleplay-save-film-cast',
    'roleplay-open-cast-film',
    'roleplay-open-gallery',
    'roleplay-remix-day',
  ]) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
  for (const name of ['Save to Cast', 'Open on Cast', 'Open in Gallery', 'Same look, new short']) {
    await expect(page.getByRole('button', { name })).toHaveCount(0);
    await expect(page.getByRole('link', { name })).toHaveCount(0);
  }
}

// The Cast store is IndexedDB-authoritative (the localStorage seed is only read on first load).
async function castRecordLook(page: Page): Promise<string | null> {
  return page.evaluate(
    castId =>
      new Promise<string | null>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error ?? new Error('idb open failed'));
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.close();
            resolve(null);
            return;
          }
          const get = db
            .transaction('kv', 'readonly')
            .objectStore('kv')
            .get('comfy-prompt-characters-v1');
          get.onsuccess = () => {
            db.close();
            const store = (get.result as { value?: { characters?: unknown[] } } | undefined)
              ?.value;
            const record = (store?.characters ?? []).find(
              entry => (entry as { id?: string }).id === castId
            ) as { bio?: { look?: string } } | undefined;
            resolve(record?.bio?.look ?? null);
          };
          get.onerror = () => reject(get.error ?? new Error('idb get failed'));
        };
      }),
    CAST
  );
}

for (const [where, path] of [
  ['desk', '/story'],
  ['phone', '/m/story'],
] as const) {
  test(`${where} Story saves its lead to Cast by itself`, async ({ page }) => {
    await seed(page, [beat('b1', 'The letter')]);
    if (where === 'phone') {
      await page.setViewportSize({ width: 390, height: 844 });
    }
    await gotoStable(page, `${path}?character=${CAST}`);
    await dismissBlockingOverlays(page);
    // The seeded Cast record has no look; Story's bible says "yellow raincoat".
    await expect.poll(() => castRecordLook(page), { timeout: 30_000 }).toBe('yellow raincoat');
  });
}
