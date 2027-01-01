import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { ensureFilmWorkspace, ensureStudioWorkspace } from './helpers/gallery';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * One top bar on every page (the owner's choice): the film's steps stay in view on a tool's page,
 * the tools are under More, and opening one changes no setting. There is no sidebar.
 */

const MODE_KEY = 'comfy-workspace-mode-v1';

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const storedMode = (page: Page) =>
  page.evaluate(key => localStorage.getItem(key)?.replace(/"/g, ''), MODE_KEY);

/** Opens More, again if the click came before the page was live. */
async function openMore(page: Page) {
  const menu = page.getByTestId('play-kiosk-more-menu');
  await expect(async () => {
    // On a phone it is the bottom bar's.
    const opener = page.locator(
      '[data-testid="play-kiosk-more"]:visible, [data-testid="play-kiosk-dock-more"]:visible'
    );
    if (!(await menu.isVisible())) await opener.click();
    await expect(menu).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  return menu;
}

for (const [controls, prepare] of [
  ['fewer', ensureFilmWorkspace],
  ['more', ensureStudioWorkspace],
] as const) {
  test(`${controls} controls: the film's steps on a tool's page, no sidebar, and a tool opens without changing that`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await prepare(page);
    await gotoStable(page, '/compose');
    await dismissBlockingOverlays(page);
    const steps = page.getByRole('navigation', { name: 'Film sections' });
    for (const name of ['Film', 'Short', 'Outfit', 'Script', 'Shot', 'Cut', 'Gallery']) {
      await expect(steps.getByRole('link', { name, exact: true })).toBeVisible({ timeout: 20_000 });
    }
    // Story waits for the first cut film, but never did with more controls.
    const story = steps.getByRole('link', { name: 'Story', exact: true });
    if (controls === 'more') await expect(story).toBeVisible();
    else await expect(story).toHaveCount(0);
    await expect(page.getByTestId('nav-account')).toHaveCount(0);
    // The page has the sidebar's width back: its middle is the window's.
    const heading = page.getByRole('main').or(page.locator('.page-enter')).first();
    const box = (await heading.boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - 720)).toBeLessThan(12);

    const before = await storedMode(page);
    const menu = await openMore(page);
    await menu.getByRole('link', { name: 'Inpaint', exact: true }).click();
    await expect(page).toHaveURL(/\/inpaint/, { timeout: 20_000 });
    await expect(steps.getByRole('link', { name: 'Cut', exact: true })).toBeVisible();
    expect(await storedMode(page)).toBe(before);
    expect(before).toBe(controls === 'fewer' ? 'play' : 'studio');
  });
}

for (const width of [1440, 1100]) {
  test(`at ${width} px the steps are in the same place on every page, with Continue or without, whatever the film's line says`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await ensureFilmWorkspace(page);
    await page.addInitScript(() => {
      localStorage.setItem(
        'comfy-play-metrics-v1',
        JSON.stringify({ version: 1, firstPlayCampaignAt: Date.now() })
      );
    });
    const film = page
      .getByRole('navigation', { name: 'Film sections' })
      .getByRole('link', { name: 'Film', exact: true });
    const line = page.getByTestId('play-kiosk-progress');
    const at: Record<string, number> = {};
    const chips: Record<string, number> = {};
    for (const path of ['/compose', '/cut', '/play']) {
      await gotoStable(page, path);
      await dismissBlockingOverlays(page);
      await expect(page.getByTestId('notification-bell')).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(500);
      chips[path] = await page.locator('header [data-testid="play-continue-chip"]:visible').count();
      at[path] = Math.round((await film.boundingBox())!.x);
      // The shortest and the longest the line can be (lib/play/step-machine.ts).
      for (const words of ['Film', 'Film · Outfit (optional)']) {
        await line.evaluate((node, text) => (node.textContent = text), words);
        at[`${path} ${words}`] = Math.round((await film.boundingBox())!.x);
        expect(await line.evaluate(n => n.scrollWidth <= n.clientWidth), `${words}: whole`).toBe(true);
      }
    }
    expect(new Set(Object.values(chips)).size, `with and without Continue: ${JSON.stringify(chips)}`).toBe(2);
    expect(new Set(Object.values(at)).size, JSON.stringify(at)).toBe(1);
  });
}

test('a pin in More keeps the menu open, comes first, and stays after a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await ensureFilmWorkspace(page);
  await gotoStable(page, '/gallery');
  let menu = await openMore(page);
  const names = () => menu.getByTestId('more-tool').getByRole('link').allTextContents();
  await expect(menu.getByRole('link', { name: 'Compose', exact: true })).toBeVisible();
  expect((await names())[0]).not.toBe('Compose');
  await menu.getByRole('button', { name: 'Pin Compose' }).click();
  await expect(menu).toBeVisible();
  await expect.poll(async () => (await names())[0]).toBe('Compose');
  await expect(menu.getByRole('button', { name: 'Pin Compose' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await page.waitForTimeout(1_000);
  await gotoStable(page, '/gallery');
  menu = await openMore(page);
  await expect.poll(async () => (await names())[0]).toBe('Compose');
});

test('More from the keyboard: the arrows walk the pages, Escape gives the focus back', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await ensureFilmWorkspace(page);
  await gotoStable(page, '/gallery');
  const trigger = page.getByTestId('play-kiosk-more');
  const menu = await openMore(page);
  // The pages come with the session, a moment after the first paint.
  await expect(menu.getByTestId('more-tool').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('link', { name: 'Queue', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const first = menu.getByTestId('more-tool').first();
  await expect(first.getByRole('link')).toBeFocused();
  // Tab reaches its pin; the arrows go on from there to the next page.
  await page.keyboard.press('Tab');
  await expect(first.getByRole('button')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByTestId('more-tool').nth(1).getByRole('link')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('More stays inside the screen and scrolls; every item is at least 44 px tall', async ({
    page,
  }) => {
    await ensureFilmWorkspace(page);
    await gotoStable(page, '/compose');
    await dismissBlockingOverlays(page);
    const menu = await openMore(page);
    const box = (await menu.boundingBox())!;
    const dock = (await page.getByTestId('play-kiosk-dock').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.y + box.height).toBeLessThanOrEqual(dock.y);
    const sizes = await menu.evaluate(panel =>
      [...panel.querySelectorAll<HTMLElement>('a, button')]
        .filter(item => item.offsetParent !== null)
        .map(item => ({
          name: item.getAttribute('aria-label') ?? item.textContent ?? '',
          height: item.offsetHeight,
          width: item.offsetWidth,
          cut: item.scrollWidth > item.clientWidth,
        }))
    );
    expect(sizes.length).toBeGreaterThan(12);
    expect(sizes.filter(item => item.height < 44 || item.width < 44 || item.cut)).toEqual([]);
    const last = menu.getByRole('link', { name: 'Report a bug' });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
  });

  test('a page’s own Queue bar sits on top of the tabs, neither over the other', async ({ page }) => {
    for (const prepare of [ensureFilmWorkspace, ensureStudioWorkspace]) {
      await prepare(page);
      for (const path of ['/refine', '/inpaint', '/compose']) {
        await gotoStable(page, path);
        await dismissBlockingOverlays(page);
        const bar = page.locator('.ui-mobile-dock').first();
        await expect(bar).toBeVisible({ timeout: 20_000 });
        const dock = page.getByRole('navigation', { name: 'Film', exact: true });
        await expect(dock).toBeVisible();
        await expect
          .poll(
            async () =>
              Math.round(
                (await dock.boundingBox())!.y -
                  ((await bar.boundingBox())!.y + (await bar.boundingBox())!.height)
              ),
            { message: path }
          )
          .toBe(0);
      }
    }
  });
});
