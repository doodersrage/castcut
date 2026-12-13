import { test, expect, type Page, type Route } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { ensureFilmWorkspace } from './helpers/gallery';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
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

/** A picked Cast, so the header's Continue button is there too (the tightest phone header). */
const CAST = 'e2e-header-status';
const cast = {
  version: 1,
  characters: [
    {
      id: CAST,
      name: 'Status Cast',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a woman in her thirties',
      bio: { name: 'Status Cast', look: 'a woman', personality: 'calm' },
    },
  ],
  removedIds: [],
};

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
      await expect(line).toHaveAccessibleName('ComfyUI ready, nothing rendering. Open the Queue');
      // Nothing going: no ▾. Where the film is (Film item 3) stays under the name from sm up;
      // on a phone the bottom tabs mark the step.
      await expect(page.locator('[data-testid="active-jobs-chip"]:visible')).toHaveCount(0);
      if (name === 'desk') {
        await expect(page.getByTestId('play-kiosk-progress')).toHaveText(/^Film · /);
      } else {
        await expect(page.getByTestId('play-kiosk-progress')).toBeHidden();
      }
      await expectFits(page, size.width);

      await expect(async () => {
        if (!/\/queue$/.test(page.url())) {
          await line.focus();
          await page.keyboard.press('Enter');
        }
        await expect(page).toHaveURL(/\/queue$/, { timeout: 3_000 });
      }).toPass({ timeout: 20_000 });
    });

    test('Castcut’s own server not answering: said so, not "ComfyUI offline"', async ({ page }) => {
      await page.route('**/api/health**', (route: Route) => route.abort('connectionrefused'));
      await standInJobs(page, { jobs: [] });
      await gotoStable(page, '/gallery');
      const line = page.getByTestId('app-status-line');
      await expect(line).toHaveAttribute('data-engine', 'no-answer', { timeout: 20_000 });
      await expect(line).not.toContainText('ComfyUI offline');
      await expect(
        page.getByTestId(name === 'desk' ? 'app-status-text' : 'app-status-short')
      ).toHaveText(name === 'desk' ? 'Castcut’s server isn’t answering' : 'Server offline');
      if (name === 'phone') {
        const box = await line.boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }
      await expectFits(page, size.width);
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
      await seedSettingsCacheOnNextLoad(
        page,
        { shared: { activeCharacterId: CAST }, characters: cast },
        { once: true }
      );
      // A film begun: the header's Continue button shows beside the line.
      await page.addInitScript(() => {
        window.localStorage.setItem(
          'comfy-play-metrics-v1',
          JSON.stringify({ version: 1, firstPlayCampaignAt: Date.now() })
        );
      });
      await gotoStable(page, '/gallery');
      const line = page.getByTestId('app-status-line');
      await expect(line).toHaveAttribute('data-tone', 'busy', { timeout: 20_000 });
      if (name === 'desk') {
        await expect(page.getByTestId('app-status-text')).toHaveText(
          'ComfyUI ready · Writing the episode · 2 waiting'
        );
        // Shown whole at 1440, not cut with "…".
        const text = page.getByTestId('app-status-text');
        const [scroll, client] = await text.evaluate(el => [el.scrollWidth, el.clientWidth]);
        expect(scroll).toBeLessThanOrEqual(client);
      } else {
        await expect(page.getByTestId('app-status-short')).toHaveText('2 waiting · 1 running');
        // Beside Continue and More, the first part shows whole: how many wait (the pulsing dot
        // already says something runs).
        const first = page.getByTestId('app-status-short').locator('span').first();
        await expect(first).toHaveText('2 waiting');
        const [part, line] = await Promise.all([
          first.evaluate(el => [el.scrollWidth, el.clientWidth]),
          page.getByTestId('app-status-line').boundingBox(),
        ]);
        expect(part[0]).toBeLessThanOrEqual(part[1]!);
        expect(line!.width).toBeGreaterThan(60);
        // One place says it: the corner's count badge steps aside for the header.
        await expect(page.getByTestId('system-tray-count')).toBeHidden();
      }
      await expect(line).toHaveAccessibleName(
        'ComfyUI ready, Writing the episode, 2 waiting. Open the Queue'
      );
      // No ETA: the server's jobs carry none, and none is made up.
      await expect(line).not.toContainText(/left|~/);
      await expect(page.locator('header [data-testid="play-continue-chip"]:visible')).toHaveCount(1);
      await expectFits(page, size.width);
      const more = await page.getByTestId('play-kiosk-more').boundingBox();
      expect(more!.x + more!.width).toBeLessThanOrEqual(size.width);

      const toggle = page.locator('[data-testid="active-jobs-chip"]:visible').first();
      if (name === 'phone') {
        // A thumb's tap area: at least 44 px for the line and its ▾.
        const [lineBox, toggleBox] = await Promise.all([line.boundingBox(), toggle.boundingBox()]);
        expect(lineBox!.height).toBeGreaterThanOrEqual(44);
        expect(toggleBox!.height).toBeGreaterThanOrEqual(44);
        expect(toggleBox!.width).toBeGreaterThanOrEqual(44);
      }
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

for (const width of [1024, 1280, 1440] as const) {
  test(`desk ${width}: the tab row stays still while the line’s words change; the film’s step and the count stay whole`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    let mode: 'idle' | 'offline' | 'rendering' | 'no-answer' = 'idle';
    await page.route('**/api/health**', (route: Route) =>
      mode === 'no-answer'
        ? route.abort('connectionrefused')
        : route.fulfill({
            json: {
              llm: { ok: true },
              comfyui: { ok: mode !== 'offline', queuePending: 0, queueRunning: 0 },
              diffusers: { ok: false },
            },
          })
    );
    await page.route(/\/api\/jobs(?:\?.*)?$/, (route: Route) =>
      route.fulfill({ json: mode === 'rendering' ? busy : { jobs: [] } })
    );
    // The same page each time, Continue included.
    await seedSettingsCacheOnNextLoad(page, {
      shared: { activeCharacterId: CAST },
      characters: cast,
    });
    await page.addInitScript(() => {
      window.localStorage.setItem(
        'comfy-play-metrics-v1',
        JSON.stringify({ version: 1, firstPlayCampaignAt: Date.now() })
      );
    });
    const film = page.getByRole('navigation', { name: 'Film sections' }).getByRole('link', {
      name: 'Film',
      exact: true,
    });
    const line = page.getByTestId('app-status-line');
    const xs: Record<string, number> = {};
    for (const [next, tone] of [
      ['idle', 'ready'],
      ['offline', 'offline'],
      ['rendering', 'busy'],
      ['no-answer', 'warn'],
    ] as const) {
      mode = next;
      await gotoStable(page, '/gallery');
      await expect(line).toHaveAttribute('data-tone', tone, { timeout: 20_000 });
      await expect(page.locator('header [data-testid="play-continue-chip"]:visible')).toHaveCount(1);
      await page.waitForTimeout(300);
      // Where the film is (Film item 3) stays beside the line, whole.
      const caption = page.getByTestId('play-kiosk-progress');
      await expect(caption).toHaveText(/^Film · /);
      expect(
        await caption.evaluate(n => n.scrollWidth <= n.clientWidth),
        `${width} ${next}: caption whole`
      ).toBe(true);
      if (next === 'rendering') {
        // How many wait shows whole, inside the line; the job's name is what gives way.
        const count = page.getByTestId('app-status-text').locator('[data-give="keep"]', {
          hasText: '2 waiting',
        });
        await expect(count).toBeVisible();
        const [whole, countBox, lineBox] = await Promise.all([
          count.evaluate(n => n.scrollWidth <= n.clientWidth),
          count.boundingBox(),
          line.boundingBox(),
        ]);
        expect(whole, `${width}: "2 waiting" whole`).toBe(true);
        expect(countBox!.x + countBox!.width).toBeLessThanOrEqual(lineBox!.x + lineBox!.width + 0.5);
      }
      xs[next] = Math.round((await film.boundingBox())!.x);
    }
    expect(new Set(Object.values(xs)).size, JSON.stringify(xs)).toBe(1);
  });
}

test('ComfyUI offline: the line opens the Queue, and the Queue says so with a way to Settings', async ({
  page,
}) => {
  await page.setViewportSize(DESK);
  // e2e builds hide the app's offline notice unless a test asks for it (render-backend-status.ts).
  await page.addInitScript(() => {
    (window as unknown as { __castcutRenderOffline: boolean }).__castcutRenderOffline = true;
  });
  await page.route('**/api/health**', (route: Route) =>
    route.fulfill({
      json: {
        llm: { ok: true },
        comfyui: { ok: false, queuePending: 0, queueRunning: 0 },
        diffusers: { ok: false },
      },
    })
  );
  await page.route(/\/api\/jobs(?:\?.*)?$/, (route: Route) => route.fulfill({ json: { jobs: [] } }));
  await gotoStable(page, '/gallery');
  const line = page.getByTestId('app-status-line');
  await expect(line).toHaveAttribute('data-engine', 'offline', { timeout: 20_000 });
  await expect(async () => {
    if (!/\/queue$/.test(page.url())) await line.click();
    await expect(page).toHaveURL(/\/queue$/, { timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
  const banner = page.getByTestId('render-offline-banner');
  await expect(banner).toBeVisible({ timeout: 20_000 });
  await expect(banner.getByRole('link', { name: /settings/i })).toHaveAttribute('href', /^\/settings/);
});

/** This browser's own render, timed against two that finished (an ETA the line may show). */
function renderEtaGallery(t: number) {
  const entry = (id: string, prompt: string, extra: object) => ({
    id,
    promptId: id,
    prompt,
    model: 'qwen-image-2512',
    tool: 'day',
    comfyUrl: 'http://127.0.0.1:27942',
    images: [],
    ...extra,
  });
  const done = (i: number) =>
    entry(`hs-done-${i}`, `Beat: Shot ${i} — she pours the coffee`, {
      status: 'completed',
      queuedAt: t - 600_000 + i,
      completedAt: t - 500_000 + i,
      renderDurationMs: 150_000,
    });
  return [
    entry('hs-run', 'Beat: Shot 3 — she pours the coffee', {
      status: 'running',
      queuedAt: t - 30_000,
      progressValue: 5,
      progressMax: 20,
    }),
    entry('hs-next', 'Beat: Shot 4 — she reads by the window', {
      status: 'pending',
      queuedAt: t - 20_000,
      queuePosition: 1,
    }),
    done(1),
    done(2),
  ];
}

// Nothing in the header overlaps: the film's step, the tab row, the line and Continue, in every
// state of the line. 1024 waits for the owner's choice (the caption, the tabs and the line don't
// all fit there yet: #286's open question); 1280 and 1440 hold now.
for (const width of [1024, 1280, 1440] as const) {
  test(`desk ${width}: the header's parts don't overlap, and a problem shows whole`, async ({
    page,
  }) => {
    test.fixme(width === 1024, 'Waits for the owner’s fix at 1024 (#286 open question)');
    await page.setViewportSize({ width, height: 800 });
    type Mode = 'idle' | 'offline' | 'rendering' | 'render-eta' | 'no-answer';
    let mode: Mode = 'idle';
    await page.route('**/api/health**', (route: Route) =>
      mode === 'no-answer'
        ? route.abort('connectionrefused')
        : route.fulfill({
            json: {
              llm: { ok: true },
              comfyui: {
                ok: mode !== 'offline',
                queuePending: mode === 'render-eta' ? 1 : 0,
                queueRunning: mode === 'render-eta' ? 1 : 0,
              },
              diffusers: { ok: false },
            },
          })
    );
    await page.route(/\/api\/jobs(?:\?.*)?$/, (route: Route) =>
      route.fulfill({ json: mode === 'rendering' ? busy : { jobs: [] } })
    );
    await seedSettingsCacheOnNextLoad(page, {
      shared: { activeCharacterId: CAST },
      characters: cast,
    });
    await page.addInitScript(gallery => {
      window.localStorage.setItem(
        'comfy-play-metrics-v1',
        JSON.stringify({ version: 1, firstPlayCampaignAt: Date.now() })
      );
      window.localStorage.setItem(
        'comfyui-gallery-v1',
        window.sessionStorage.getItem('hs-render-eta') === '1' ? gallery : '[]'
      );
    }, JSON.stringify(renderEtaGallery(Date.now())));
    const header = page.locator('header').first();
    const tabs = page.getByRole('navigation', { name: 'Film sections' }).getByRole('link');
    const line = page.getByTestId('app-status');
    let loaded = false;
    for (const [next, tone] of [
      ['idle', 'ready'],
      ['offline', 'offline'],
      ['rendering', 'busy'],
      ['render-eta', 'busy'],
      ['no-answer', 'warn'],
    ] as const) {
      mode = next;
      // This browser's render is seeded only for render-eta (the flag is read on load).
      if (loaded) {
        await page.evaluate(
          on => window.sessionStorage.setItem('hs-render-eta', on ? '1' : '0'),
          next === 'render-eta'
        );
      }
      await gotoStable(page, '/gallery');
      loaded = true;
      await expect(page.getByTestId('app-status-line')).toHaveAttribute('data-tone', tone, {
        timeout: 20_000,
      });
      const continueChip = header.locator('[data-testid="play-continue-chip"]:visible');
      await expect(continueChip).toHaveCount(1);
      await page.waitForTimeout(300);
      const [caption, film, last, lineBox, cont] = await Promise.all([
        page.getByTestId('play-kiosk-progress').boundingBox(),
        tabs.first().boundingBox(),
        tabs.last().boundingBox(),
        line.boundingBox(),
        continueChip.boundingBox(),
      ]);
      const at = `${width} ${next}`;
      expect(caption!.x + caption!.width, `${at}: caption left of the Film tab`).toBeLessThan(film!.x);
      expect(last!.x + last!.width, `${at}: last tab left of the line`).toBeLessThanOrEqual(
        lineBox!.x + 0.5
      );
      expect(lineBox!.x + lineBox!.width, `${at}: line left of Continue`).toBeLessThanOrEqual(
        cont!.x + 0.5
      );
      if (next === 'offline' || next === 'no-answer') {
        const problem = page.getByTestId('app-status-text').locator('span').first();
        expect(
          // The text's own width against its box (scrollWidth rounds a fractional width up).
          await problem.evaluate(n => {
            const range = document.createRange();
            range.selectNodeContents(n);
            return range.getBoundingClientRect().width <= n.getBoundingClientRect().width + 0.5;
          }),
          `${at}: "${await problem.textContent()}" whole`
        ).toBe(true);
      }
    }
  });
}
