import { test, expect, type Page, type Route } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { ensureFilmWorkspace } from './helpers/gallery';
import { gotoStable } from './helpers/navigation';
import { isolateServerStorage } from './helpers/storage';

/**
 * The header's one status line (owner's UI brief item 5): ComfyUI connected or not, what is
 * running, how many wait; it opens the Queue, from the keyboard too. Desk (1440) and phone (390):
 * idle, offline, and running + waiting. /api/health and /api/jobs are stand-ins here, as in
 * jobs-status-poller.spec.ts (the endpoint itself: jobs-status.spec.ts).
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  // The Film kiosk's header (the Studio sidebar keeps its own chips).
  await ensureFilmWorkspace(page);
});

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function standInHealth(page: Page, comfyOk: boolean) {
  await page.route('**/api/health**', (route: Route) =>
    route.fulfill({
      json: {
        llm: { ok: true },
        comfyui: { ok: comfyOk, queuePending: 0, queueRunning: 0 },
        diffusers: { ok: false },
      },
    })
  );
}

const now = Date.now();
const busy = {
  jobs: [
    {
      key: '00000000000000a1',
      kind: 'writer',
      state: 'running',
      progress: 0.4,
      startedAt: now - 60_000,
      label: 'Writing the episode',
    },
    {
      key: '00000000000000a2',
      kind: 'cut-render',
      state: 'queued',
      progress: null,
      startedAt: null,
      label: 'Film render',
    },
    {
      key: '00000000000000a3',
      kind: 'film',
      state: 'queued',
      progress: null,
      startedAt: null,
      label: 'Film encode',
    },
  ],
};

async function standInJobs(page: Page, body: unknown) {
  await page.route(/\/api\/jobs(?:\?.*)?$/, (route: Route) => route.fulfill({ json: body }));
}

/** Nothing wider than the screen, and the line inside it. */
async function expectFits(page: Page, width: number) {
  const box = await page.getByTestId('app-status').boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width);
  const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scroll).toBeLessThanOrEqual(width);
}

for (const [name, size] of [
  ['desk', DESK],
  ['phone', PHONE],
] as const) {
  test.describe(`header status line (${name})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(size);
    });

    test('idle and connected: ComfyUI ready, nothing rendering; opens the Queue from the keyboard', async ({
      page,
    }) => {
      await standInHealth(page, true);
      await standInJobs(page, { jobs: [] });
      await gotoStable(page, '/gallery');
      const line = page.getByTestId('app-status-line');
      await expect(line).toHaveAttribute('data-tone', 'ready', { timeout: 20_000 });
      if (name === 'desk') {
        await expect(page.getByTestId('app-status-text')).toHaveText(
          'ComfyUI ready · nothing rendering'
        );
      } else {
        await expect(page.getByTestId('app-status-short')).toHaveText('ComfyUI ready');
      }
      await expect(line).toHaveAccessibleName(/ComfyUI ready.*open the Queue/);
      // Nothing going: no ▾, and the film's step is no longer in the header.
      await expect(page.locator('[data-testid="active-jobs-chip"]:visible')).toHaveCount(0);
      await expect(page.getByTestId('play-kiosk-progress')).toHaveCount(0);
      await expect(page.getByRole('banner')).not.toContainText(/Film · (start|\d of \d)/);
      await expectFits(page, size.width);

      await expect(async () => {
        if (!/\/queue$/.test(page.url())) {
          await line.focus();
          await page.keyboard.press('Enter');
        }
        await expect(page).toHaveURL(/\/queue$/, { timeout: 3_000 });
      }).toPass({ timeout: 20_000 });
    });

    test('offline: ComfyUI offline, in words', async ({ page }) => {
      await standInHealth(page, false);
      await standInJobs(page, { jobs: [] });
      await gotoStable(page, '/gallery');
      const line = page.getByTestId('app-status-line');
      await expect(line).toHaveAttribute('data-engine', 'offline', { timeout: 20_000 });
      await expect(line).toHaveAttribute('data-tone', 'offline');
      await expect(
        page.getByTestId(name === 'desk' ? 'app-status-text' : 'app-status-short')
      ).toHaveText('ComfyUI offline');
      await expectFits(page, size.width);
    });

    test('running + waiting: what runs and how many wait; ▾ opens the jobs panel', async ({
      page,
    }) => {
      await standInHealth(page, true);
      await standInJobs(page, busy);
      await gotoStable(page, '/gallery');
      const line = page.getByTestId('app-status-line');
      await expect(line).toHaveAttribute('data-tone', 'busy', { timeout: 20_000 });
      if (name === 'desk') {
        await expect(page.getByTestId('app-status-text')).toHaveText(
          'ComfyUI ready · Writing the episode · 2 waiting'
        );
      } else {
        await expect(page.getByTestId('app-status-short')).toHaveText('1 running · 2 waiting');
        // One place says it: the corner's count badge steps aside for the header.
        await expect(page.getByTestId('system-tray-count')).toBeHidden();
      }
      await expect(line).toHaveAccessibleName(/Writing the episode.*2 waiting.*open the Queue/);
      // No ETA: the server's jobs carry none, and none is made up.
      await expect(line).not.toContainText(/left|~/);
      await expectFits(page, size.width);

      const toggle = page.locator('[data-testid="active-jobs-chip"]:visible').first();
      await expect(toggle).toHaveAccessibleName('Show jobs here, 3 active');
      const section = page.getByTestId('server-jobs-section');
      await expect(async () => {
        if (!(await section.isVisible())) await toggle.click();
        await expect(section).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 15_000 });
      await expect(section.getByTestId('server-job-row')).toHaveCount(3);

      await page.keyboard.press('Escape');
      await expect(async () => {
        if (!/\/queue$/.test(page.url())) await line.click();
        await expect(page).toHaveURL(/\/queue$/, { timeout: 3_000 });
      }).toPass({ timeout: 20_000 });
    });
  });
}
