import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { ensureStudioWorkspace } from './helpers/gallery';
import { gotoStable } from './helpers/navigation';
import { isolateServerStorage } from './helpers/storage';
import {
  expectLineRules,
  LINE_STATES,
  ownRender,
  standInLineState,
  type LineMode,
} from './helpers/header-status';

/**
 * The app's one status line beyond the Film header (owner, 3A): the Studio sidebar's foot (it
 * replaced the health dot and the "1 job" chip) and the phone view's compact form (the dot and
 * one count, opening the jobs panel). The Film header's own checks: header-status.spec.ts.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

/** Loads `path` once per state, render-eta's own render seeded on load. */
async function eachState(
  page: Page,
  path: string,
  check: (state: (typeof LINE_STATES)[number]) => Promise<void>
) {
  let mode: LineMode = 'idle';
  await standInLineState(page, () => mode);
  let loaded = false;
  for (const state of LINE_STATES) {
    mode = state.mode;
    if (loaded) {
      await page.evaluate(
        on => window.sessionStorage.setItem('hs-render-eta', on ? '1' : '0'),
        ownRender(state)
      );
    }
    await gotoStable(page, path);
    loaded = true;
    await check(state);
  }
}

for (const width of [1440, 1280, 1024] as const) {
  test(`studio ${width}: the sidebar's status line says it in words, whole, inside the sidebar`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 800 });
    await ensureStudioWorkspace(page);
    const sidebar = page.locator('aside').first();
    const line = sidebar.getByTestId('app-status-line');
    await eachState(page, '/gallery', async state => {
      const at = `studio ${width} ${state.mode}`;
      await expect(line).toHaveAttribute('data-tone', state.tone, { timeout: 20_000 });
      await expect(line).toHaveAttribute('data-full-text', state.text, { timeout: 20_000 });
      // Rows enough for every piece: nothing drops in the sidebar.
      await expect(sidebar.getByTestId('app-status-text')).toHaveText(state.text);
      // The old dot and jobs chip are gone: one place says it.
      await expect(page.getByTestId('connection-health-chip')).toHaveCount(0);
      await page.waitForTimeout(300);
      const [side, wrap, settings] = await Promise.all([
        sidebar.boundingBox(),
        sidebar.getByTestId('app-status').boundingBox(),
        sidebar.getByTestId('nav-settings').boundingBox(),
      ]);
      expect(wrap!.x, `${at}: inside the sidebar`).toBeGreaterThanOrEqual(side!.x);
      expect(wrap!.x + wrap!.width, `${at}: inside the sidebar`).toBeLessThanOrEqual(
        side!.x + side!.width + 0.5
      );
      expect(wrap!.y + wrap!.height, `${at}: above Settings`).toBeLessThanOrEqual(settings!.y + 0.5);
      await expectLineRules(line, sidebar.getByTestId('app-status-text'), state.never, at);
    });
  });
}

test('studio: the sidebar line opens the Queue; its ▾ opens the jobs panel', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await ensureStudioWorkspace(page);
  await standInLineState(page, () => 'rendering');
  await gotoStable(page, '/gallery');
  const sidebar = page.locator('aside').first();
  const line = sidebar.getByTestId('app-status-line');
  await expect(line).toHaveAttribute('data-tone', 'busy', { timeout: 20_000 });
  await expect(line).toHaveAccessibleName(
    'ComfyUI ready, Writing the episode, 2 waiting. Open the Queue'
  );
  const toggle = sidebar.getByTestId('active-jobs-chip');
  await expect(toggle).toHaveAccessibleName('Show jobs here, 3 active');
  const section = page.getByTestId('server-jobs-section');
  await expect(async () => {
    if (!(await section.isVisible())) await toggle.press('Enter');
    await expect(section).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await expect(section.getByTestId('server-job-row')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(async () => {
    if (!/\/queue$/.test(page.url())) await line.click();
    await expect(page).toHaveURL(/\/queue$/, { timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
});

test.describe('phone view: the compact status', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the dot and what fits of its words, a problem always named, in every state', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const header = page.getByTestId('mobile-studio-header');
    const compact = header.getByTestId('app-status-compact');
    await eachState(page, '/m', async state => {
      const at = `phone ${state.mode}`;
      await expect(compact).toHaveAttribute('data-tone', state.tone, { timeout: 20_000 });
      // Needs you, then a problem in words, then waiting, then running: as many whole pieces
      // as fit, in that order; what must show (a problem, never the dot alone) shows.
      const want = state.compact;
      const count = compact.getByTestId('app-status-compact-count');
      if (want) {
        await expect(count, at).toBeVisible();
        await page.waitForTimeout(300);
        const shown = await count
          .locator('[data-role]')
          .evaluateAll(nodes => nodes.map(n => (n as HTMLElement).dataset.shown ?? ''));
        const all = want.split(' · ');
        expect(shown.length, `${at}: something shows`).toBeGreaterThan(0);
        expect(
          shown.every((piece, i) => i === 0 || all.indexOf(piece) > all.indexOf(shown[i - 1]!)) &&
            shown.every(piece => all.includes(piece)),
          `${at}: ${JSON.stringify(shown)} are pieces of "${want}", in order`
        ).toBe(true);
        await expectLineRules(compact, count, state.compactNever, at);
      } else await expect(count, at).toHaveCount(0);
      // A count beside the dot: the icon alone, no name or film line (owner, 3B).
      const brand = header.getByTestId('mobile-studio-brand');
      if (want) await expect(brand, `${at}: the icon alone`).toBeHidden();
      else await expect(brand, `${at}: the name back`).toBeVisible();
      // The whole line is read out (and is the tooltip).
      await expect(compact).toHaveAccessibleName(
        state.opens === 'jobs' ? /\. Show jobs$/ : /\. Open the Queue$/
      );
      // Never a press that does nothing: the jobs panel only when it has something to show.
      await expect(compact).toHaveAttribute('data-opens', state.opens);
      await page.waitForTimeout(300);
      const [box, desk, headerBox] = await Promise.all([
        compact.boundingBox(),
        header.getByTestId('mobile-desk-play').boundingBox(),
        header.boundingBox(),
      ]);
      expect(box!.height, `${at}: a thumb's tap area`).toBeGreaterThanOrEqual(44);
      expect(box!.width, `${at}: a thumb's tap area`).toBeGreaterThanOrEqual(44);
      expect(box!.x + box!.width, `${at}: left of Desk`).toBeLessThanOrEqual(desk!.x + 0.5);
      expect(desk!.x + desk!.width, `${at}: Desk on screen`).toBeLessThanOrEqual(390);
      expect(box!.y, `${at}: inside the header`).toBeGreaterThanOrEqual(headerBox!.y - 0.5);
      expect(box!.y + box!.height, `${at}: inside the header`).toBeLessThanOrEqual(
        headerBox!.y + headerBox!.height + 0.5
      );
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(overflow, `${at}: nothing wider than the phone`).toBeLessThanOrEqual(1);
    });
  });

  test('it opens the jobs panel; the corner badge steps aside', async ({ page }) => {
    await standInLineState(page, () => 'rendering');
    await gotoStable(page, '/m');
    const compact = page.getByTestId('mobile-studio-header').getByTestId('app-status-compact');
    await expect(
      compact.getByTestId('app-status-compact-count').locator('[data-role]').first()
    ).toHaveAttribute('data-shown', '2 waiting', { timeout: 20_000 });
    await expect(compact).toHaveAccessibleName(
      'ComfyUI ready, Writing the episode, 2 waiting. Show jobs'
    );
    await expect(page.getByTestId('system-tray-count')).toBeHidden();
    const section = page.getByTestId('server-jobs-section');
    await expect(async () => {
      if (!(await section.isVisible())) await compact.click();
      await expect(section).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
    await expect(section.getByTestId('server-job-row')).toHaveCount(3);
  });
});
