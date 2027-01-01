import { test, expect, type Page, type Route } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { ensureFilmWorkspace } from './helpers/gallery';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { isolateServerStorage } from './helpers/storage';
import {
  busy,
  expectLineRules,
  LINE_STATES,
  ownRender,
  standInLineState,
  type LineMode,
} from './helpers/header-status';

/**
 * The header's one status line (owner's UI brief item 5): ComfyUI connected or not, what is
 * running, how many wait; it opens the Queue, from the keyboard too. Desk (1440) and phone (390):
 * idle, offline, and running + waiting. /api/health and /api/jobs are stand-ins here, as in
 * jobs-status-poller.spec.ts (the endpoint itself: jobs-status.spec.ts).
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  // The Film kiosk's header (on every page).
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

// The desk's line (the phone's Film header shows the compact form: the tests at the end).
for (const [name, size] of [['desk', DESK]] as const) {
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
      await expect(page.getByTestId('app-status-text')).toHaveText(
        'ComfyUI ready · nothing rendering'
      );
      await expect(line).toHaveAccessibleName('ComfyUI ready, nothing rendering. Open the Queue');
      // Nothing going: no ▾. Where the film is (Film item 3) stays under the name from sm up;
      // on a phone the bottom tabs mark the step.
      await expect(page.locator('[data-testid="active-jobs-chip"]:visible')).toHaveCount(0);
      await expect(page.getByTestId('play-kiosk-progress')).toHaveText(/^Film · /);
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
      await expect(page.getByTestId('app-status-text')).toHaveText(
        'Castcut’s server isn’t answering'
      );
      await expectFits(page, size.width);
    });

    test('offline: ComfyUI offline, in words', async ({ page }) => {
      await standInHealth(page, false);
      await standInJobs(page, { jobs: [] });
      await gotoStable(page, '/gallery');
      const line = page.getByTestId('app-status-line');
      await expect(line).toHaveAttribute('data-engine', 'offline', { timeout: 20_000 });
      await expect(line).toHaveAttribute('data-tone', 'offline');
      await expect(page.getByTestId('app-status-text')).toHaveText('ComfyUI offline');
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
      await expect(page.getByTestId('app-status-text')).toHaveText(
        'ComfyUI ready · Writing the episode · 2 waiting'
      );
      // Shown whole at 1440, not cut with "…".
      const text = page.getByTestId('app-status-text');
      const [scroll, client] = await text.evaluate(el => [el.scrollWidth, el.clientWidth]);
      expect(scroll).toBeLessThanOrEqual(client);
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
        const count = page.getByTestId('app-status-text').locator('[data-role="count"]', {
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

// Nothing in the header overlaps: the film's step, the tab row, the line and Continue, in every
// state of the line; ComfyUI's state, a count and a problem show whole. At 1024–1279 the tabs are
// padded less and "nothing rendering" is left out (owner, 4C).
for (const width of [1024, 1280, 1440] as const) {
  test(`desk ${width}: the header's parts don't overlap, and nothing that is never cut is cut`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 800 });
    let mode: LineMode = 'idle';
    await standInLineState(page, () => mode);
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
    const header = page.locator('header').first();
    const tabs = page.getByRole('navigation', { name: 'Film sections' }).getByRole('link');
    const wrap = page.getByTestId('app-status');
    const line = page.getByTestId('app-status-line');
    let loaded = false;
    let headerHeight: number | undefined;
    for (const state of LINE_STATES) {
      mode = state.mode;
      // This browser's render is seeded only for render-eta (the flag is read on load).
      if (loaded) {
        await page.evaluate(
          on => window.sessionStorage.setItem('hs-render-eta', on ? '1' : '0'),
          ownRender(state)
        );
      }
      await gotoStable(page, '/gallery');
      loaded = true;
      await expect(line).toHaveAttribute('data-tone', state.tone, { timeout: 20_000 });
      await expect(line).toHaveAttribute('data-full-text', state.text, { timeout: 20_000 });
      const continueChip = header.locator('[data-testid="play-continue-chip"]:visible');
      await expect(continueChip).toHaveCount(1);
      await page.waitForTimeout(300);
      const [caption, film, last, lineBox, cont] = await Promise.all([
        page.getByTestId('play-kiosk-progress').boundingBox(),
        tabs.first().boundingBox(),
        tabs.last().boundingBox(),
        wrap.boundingBox(),
        continueChip.boundingBox(),
      ]);
      const at = `${width} ${state.mode}`;
      // Soft: every state that misses is listed (6f8e020d: 1024 spilled).
      expect
        .soft(caption!.x + caption!.width, `${at}: caption left of the Film tab`)
        .toBeLessThan(film!.x);
      expect
        .soft(
          await page.getByTestId('play-kiosk-progress').evaluate(n => n.scrollWidth <= n.clientWidth),
          `${at}: caption whole`
        )
        .toBe(true);
      expect
        .soft(last!.x + last!.width, `${at}: last tab left of the line`)
        .toBeLessThanOrEqual(lineBox!.x + 0.5);
      expect
        .soft(lineBox!.x + lineBox!.width, `${at}: line left of Continue`)
        .toBeLessThanOrEqual(cont!.x + 0.5);
      const text = page.getByTestId('app-status-text');
      await expectLineRules(line, text, state.never, at);
      if (width === 1024 && 'at1024' in state) {
        const shown = await text
          .locator('[data-role]')
          .evaluateAll(nodes => nodes.map(n => (n as HTMLElement).dataset.shown ?? ''));
        expect.soft(shown, `${at}: what shows`).toEqual(state.at1024);
      }
      // One row, but for what never drops when it alone is wider than the room: then a
      // second row, never a cut word. Either way the line stays inside the header.
      const twoRows = 'twoRowsBelow' in state && width < state.twoRowsBelow;
      const [textBox, headerBox] = await Promise.all([text.boundingBox(), header.boundingBox()]);
      // One row's height: the line's own.
      const rowHeight = await text.evaluate(n => {
        const style = getComputedStyle(n.querySelector('[data-role]') ?? n);
        const line = parseFloat(style.lineHeight);
        return Number.isFinite(line) ? line : parseFloat(style.fontSize) * 1.2;
      });
      expect
        .soft(Math.round(textBox!.height / rowHeight), `${at}: rows`)
        .toBe(twoRows ? 2 : 1);
      expect
        .soft(textBox!.y + textBox!.height, `${at}: inside the header`)
        .toBeLessThanOrEqual(headerBox!.y + headerBox!.height);
      // The header's height never changes with the line's words.
      headerHeight ??= headerBox!.height;
      expect.soft(headerBox!.height, `${at}: the header's height`).toBe(headerHeight);
    }
  });
}

// The Film header at phone width (390), every state: the compact form (owner, #286 C), as on the
// phone view: what fits of its words by the same rule, what never drops there (both "1 needs you"
// and a problem, on two rows), nothing cut or clipped (a hidden second row fails), no ▾, all
// inside the header and beside Continue and More.
test('phone 390: every state, the compact form, whole, inside the header, no ▾', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(PHONE);
  let mode: LineMode = 'idle';
  await standInLineState(page, () => mode);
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
  const header = page.locator('header').first();
  const compact = header.getByTestId('app-status-compact');
  const count = compact.getByTestId('app-status-compact-count');
  let loaded = false;
  let headerHeight: number | undefined;
  for (const state of LINE_STATES) {
    mode = state.mode;
    if (loaded) {
      await page.evaluate(
        on => window.sessionStorage.setItem('hs-render-eta', on ? '1' : '0'),
        ownRender(state)
      );
    }
    await gotoStable(page, '/gallery');
    loaded = true;
    const at = `phone ${state.mode}`;
    await expect(compact).toHaveAttribute(
      'title',
      `${state.text}. ${state.opens === 'jobs' ? 'Show jobs' : 'Open the Queue'}`,
      { timeout: 20_000 }
    );
    // Never a press that does nothing: the jobs panel only when it has something to show.
    await expect.soft(compact, at).toHaveAttribute('data-opens', state.opens);
    await expect(header.locator('[data-testid="play-continue-chip"]:visible')).toHaveCount(1);
    await page.waitForTimeout(300);
    // No ▾ at phone width, and no line: the compact form is the one status.
    await expect.soft(header.locator('[data-testid="active-jobs-chip"]:visible'), at).toHaveCount(0);
    await expect.soft(header.locator('[data-testid="app-status-line"]:visible'), at).toHaveCount(0);
    if (state.compact) await expectLineRules(compact, count, state.phoneNever, at);
    else await expect.soft(count, `${at}: the dot alone`).toHaveCount(0);
    const [box, headerBox, more] = await Promise.all([
      compact.boundingBox(),
      header.boundingBox(),
      // More is the dock's there; the bell ends the header's row.
      page.getByTestId('notification-bell').boundingBox(),
    ]);
    // Inside the header, up and down as well as across; a thumb's tap area.
    expect.soft(box!.y, `${at}: inside the header (top)`).toBeGreaterThanOrEqual(headerBox!.y - 0.5);
    expect
      .soft(box!.y + box!.height, `${at}: inside the header (bottom)`)
      .toBeLessThanOrEqual(headerBox!.y + headerBox!.height + 0.5);
    expect.soft(box!.x, `${at}: on screen`).toBeGreaterThanOrEqual(0);
    expect.soft(box!.height, `${at}: a thumb's tap area`).toBeGreaterThanOrEqual(44);
    expect.soft(box!.width, `${at}: a thumb's tap area`).toBeGreaterThanOrEqual(44);
    expect.soft(more!.x + more!.width, `${at}: the bell on screen`).toBeLessThanOrEqual(PHONE.width);
    headerHeight ??= headerBox!.height;
    expect.soft(headerBox!.height, `${at}: the header's height`).toBe(headerHeight);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect.soft(overflow, `${at}: nothing wider than the phone`).toBeLessThanOrEqual(1);
  }
});

test.describe('phone 390, touch', () => {
  test.use({ hasTouch: true });

test('phone 390: needs you + LLM offline on two rows; a tap, or Enter, opens the jobs panel', async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await standInLineState(page, () => 'needs-you-llm');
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
  await gotoStable(page, '/gallery');
  const header = page.locator('header').first();
  const compact = header.getByTestId('app-status-compact');
  await expect(compact).toHaveAttribute('data-tone', 'warn', { timeout: 20_000 });
  await page.waitForTimeout(300);
  const count = compact.getByTestId('app-status-compact-count');
  const shown = await count
    .locator('[data-role]')
    .evaluateAll(nodes => nodes.map(n => (n as HTMLElement).dataset.shown ?? ''));
  expect(shown).toEqual(['1 needs you', 'LLM offline']);
  await expectLineRules(compact, count, ['1 needs you', 'LLM offline'], 'phone needs-you-llm');
  const rows = await count.evaluate(n => {
    const line = parseFloat(getComputedStyle(n).lineHeight);
    return Math.round(n.getBoundingClientRect().height / line);
  });
  expect(rows, 'two rows').toBe(2);
  await expect(header.locator('[data-testid="active-jobs-chip"]:visible')).toHaveCount(0);
  // Read out in full, and where it goes.
  await expect(compact).toHaveAccessibleName(
    'ComfyUI ready, 1 needs you, LLM offline. Show jobs'
  );
  // One place says it: the corner's count badge steps aside for the header.
  await expect(page.getByTestId('system-tray-count')).toBeHidden();
  const section = page.getByTestId('server-jobs-section');
  // From the keyboard.
  await expect(async () => {
    if (!(await section.isVisible())) {
      await compact.focus();
      await page.keyboard.press('Enter');
    }
    await expect(section).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await expect(section.getByTestId('server-job-row')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(section).toBeHidden({ timeout: 5_000 });
  // And a tap.
  await expect(async () => {
    if (!(await section.isVisible())) await compact.tap();
    await expect(section).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
});
});

// With no jobs panel to open (all well, or only a problem), the compact form goes to the Queue: a
// press used to do nothing (the tray renders nothing then). Film header at 390 and the phone
// view, by a tap and by Enter.
for (const [where, path] of [
  ['film 390', '/gallery'],
  ['phone view', '/m'],
] as const) {
  test.describe(`${where}: nothing for the panel, the Queue`, () => {
    test.use({ hasTouch: true });
    for (const mode of ['idle', 'offline'] as const) {
      for (const how of ['tap', 'Enter'] as const) {
        test(`${where} ${mode}: ${how} on the status opens the Queue`, async ({ page }) => {
          await page.setViewportSize(PHONE);
          await standInLineState(page, () => mode);
          await gotoStable(page, path);
          const compact = page.locator('header').first().getByTestId('app-status-compact');
          await expect(compact).toHaveAttribute('data-tone', mode === 'idle' ? 'ready' : 'offline', {
            timeout: 20_000,
          });
          // Soft: what a press does is the hard check below.
          await expect.soft(compact).toHaveAttribute('data-opens', 'queue');
          await expect.soft(compact).toHaveAccessibleName(/\. Open the Queue$/);
          // The Film header's Queue is the desk's; the phone view's is its own.
          const queue = path === '/m' ? '/m/queue' : '/queue';
          await expect(async () => {
            if (new URL(page.url()).pathname !== queue) {
              if (how === 'tap') await compact.tap();
              else {
                await compact.focus();
                await page.keyboard.press('Enter');
              }
            }
            await expect
              .poll(() => new URL(page.url()).pathname, { timeout: 3_000 })
              .toBe(queue);
          }).toPass({ timeout: 20_000 });
        });
      }
    }
  });
}

// The jobs panel opens only where it can show (system-tray-panel.ts systemTrayPanelCanOpen: jobs
// going, off the Queue page). A press anywhere else used to flip the tray's hidden `expanded`,
// and the panel then opened by itself when the next job started.
test.describe('390: the jobs panel never opens by itself', () => {
  test.use({ hasTouch: true });
  // Jobs come from the stand-in /api/jobs; the tray asks every 30 s while idle. At 390 the
  // closed card steps aside for the header's status (hidden, but there): it is waited for as
  // attached, and open or closed is its toggle's aria-expanded.
  const JOBS_ARRIVE = 45_000;

  /** The status's press, or a press from anything else that asks for the panel. */
  const askForPanel = (page: Page) =>
    page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('castcut:system-tray-panel', { detail: { anchor: 'top' } })
      )
    );

  test('a notice only, no jobs: a press leaves the panel closed, and it stays closed when a job starts', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    let mode: LineMode = 'idle';
    await standInLineState(page, () => mode);
    await gotoStable(page, '/gallery');
    const compact = page.locator('header').first().getByTestId('app-status-compact');
    await expect(compact).toHaveAttribute('data-tone', 'ready', { timeout: 20_000 });
    // A notice in the tray, no jobs ("Retry" with nothing to retry: a sticky failure notice).
    // The tray loads in its own chunk after the header: the status can be ready before the tray
    // listens, and an event sent then is lost (main CI 2026-12-14). Sent again until it shows.
    const tray = page.getByTestId('system-tray');
    await expect(async () => {
      if ((await tray.count()) === 0) {
        await page.evaluate(() =>
          window.dispatchEvent(new Event('comfy-retry-last-failed-queue'))
        );
      }
      await expect(tray).toContainText('No failed queue to retry', { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    // The status goes to the Queue (no panel to open); back on the page, a press from anything
    // else asking for the panel is ignored too.
    await expect.soft(compact).toHaveAttribute('data-opens', 'queue');
    await compact.tap();
    await expect.poll(() => new URL(page.url()).pathname, { timeout: 10_000 }).toBe('/queue');
    await page.goBack();
    await expect(page).toHaveURL(/\/gallery$/);
    await askForPanel(page);
    await expect(page.getByTestId('server-jobs-section')).toBeHidden();
    // A job starts: its card is there, closed.
    mode = 'rendering';
    const toggle = page.getByTestId('system-tray-toggle');
    await expect(toggle).toBeAttached({ timeout: JOBS_ARRIVE });
    await page.waitForTimeout(500);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('server-jobs-section')).toBeHidden();
  });

  test('panel open, the jobs end, a job starts again: the panel stays closed', async ({ page }) => {
    await page.setViewportSize(PHONE);
    let mode: LineMode = 'rendering';
    await standInLineState(page, () => mode);
    await gotoStable(page, '/gallery');
    const compact = page.locator('header').first().getByTestId('app-status-compact');
    await expect(compact).toHaveAttribute('data-opens', 'jobs', { timeout: 20_000 });
    const section = page.getByTestId('server-jobs-section');
    await expect(async () => {
      if (!(await section.isVisible())) await compact.tap();
      await expect(section).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
    // The jobs end (the open panel asks every 4 s): the card goes.
    mode = 'idle';
    const toggle = page.getByTestId('system-tray-toggle');
    await expect(toggle).toHaveCount(0, { timeout: JOBS_ARRIVE });
    // And come back: the card is there again, closed.
    mode = 'rendering';
    await expect(toggle).toBeAttached({ timeout: JOBS_ARRIVE });
    await page.waitForTimeout(500);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(section).toBeHidden();
  });

  // On the Queue page (which lists every job itself) the tray shows no jobs card: the status
  // there is the link to that same page (chosen over a press that does nothing), and leaving the
  // page does not open the panel. Two tests: the status's press, and a request for the panel
  // from anything else (each alone: on the old code a second press undid the first).
  for (const how of ['the status', 'a request for the panel'] as const) {
    test(`on the Queue page with jobs running, ${how}: leaving does not open the panel`, async ({
      page,
    }) => {
      await page.setViewportSize(PHONE);
      await standInLineState(page, () => 'rendering');
      await gotoStable(page, '/m/queue');
      const compact = page.locator('header').first().getByTestId('app-status-compact');
      await expect(compact).toHaveAttribute('data-tone', 'busy', { timeout: 20_000 });
      if (how === 'the status') {
        await expect.soft(compact).toHaveAttribute('data-opens', 'queue');
        await expect.soft(compact).toHaveAttribute('href', '/m/queue');
        await compact.tap();
        await page.waitForTimeout(500);
        expect(new URL(page.url()).pathname).toBe('/m/queue');
      } else {
        await askForPanel(page);
      }
      await expect(page.getByTestId('system-tray-toggle')).toHaveCount(0);
      // Off the Queue page (in the app, the tray stays): the card is there, closed.
      // By the keyboard: a pointer press outside the tray would close the panel by itself.
      await page.getByTestId('mobile-tab-film').focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/m\/film$/);
      const toggle = page.getByTestId('system-tray-toggle');
      await expect(toggle).toBeAttached({ timeout: JOBS_ARRIVE });
      await page.waitForTimeout(500);
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByTestId('server-jobs-section')).toBeHidden();
    });
  }
});
