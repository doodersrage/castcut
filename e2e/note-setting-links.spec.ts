import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { bestEngineSwitchPath, getModelsPath } from '../src/lib/app/ui-labels';

/**
 * A note that names a setting ("Quality → Advanced → Checks", "Settings → ComfyUI → Models →
 * Get models") shows the path as a link that opens it (NoteText, setting-links.ts): on the take
 * card the Checks link opens the Advanced drawer in place, at its Checks row; the Get models
 * link opens Settings on the Models section's Get models view. The phone page reads
 * ?advanced=checks too. No ComfyUI is reached: the take is seeded with its note.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const LEAD_ID = 'e2e-note-links-lead';

/** The hand-off note Fibo gives when Qwen-Image 2.1 Turbo isn't installed (client.ts), as shown. */
const NOTE = `Rendered on Rapid AIO, not Fibo 2.0 Edit Turbo: “Pick the best engine per pose” hands this pose to Rapid. Turning that off (Short or Shot page, ${bestEngineSwitchPath()}) won’t change it yet: Fibo doesn’t draw nude stills, and Qwen-Image 2.1 Turbo isn’t installed. To install it, go to ${getModelsPath()} and choose “Qwen-Image 2.1 Turbo (8-step)”.`;

async function seedShort(page: import('@playwright/test').Page) {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: LEAD_ID },
    tools: {
      day: {
        stillsCharacterId: LEAD_ID,
        slots: [{ id: 'morning', label: 'Morning', location: 'Kitchen', sceneHints: 'coffee' }],
        stills: [{ slotId: 'morning', promptId: 'p-note', status: 'queued', referenceNote: NOTE }],
      },
    },
    characters: {
      version: 1,
      characters: [
        {
          id: LEAD_ID,
          name: 'Lead',
          version: 1,
          updatedAt: Date.now(),
          reference: {
            originalFilename: 'lead-plate.png',
            originalUrl: '/icon.svg',
            isolatedFilename: 'lead-plate-cutout.png',
            isolatedUrl: '/icon.svg',
            isolated: true,
          },
          ipAdapter: { imageFilename: 'lead-face-1.png', imageUrl: '/icon.svg' },
        },
      ],
      removedIds: [],
    },
  });
}

test('a note’s setting paths are links that open the setting', async ({ page }) => {
  await seedShort(page);
  await gotoStable(page, `/day?character=${LEAD_ID}`);
  await dismissBlockingOverlays(page);

  // The take card: the note's words unchanged, its two paths links.
  const card = page.getByTestId('day-slot-reference-note-morning');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toHaveText(NOTE);
  const checks = card.getByTestId('note-link-advanced-checks');
  await expect(checks).toHaveText(bestEngineSwitchPath());
  // Its href keeps the page's params: a new tab or a copied link lands on the same Cast.
  await checks.hover();
  await expect(checks).toHaveAttribute('href', `/day?character=${LEAD_ID}&advanced=checks`);
  await expect(card.getByTestId('note-link-get-models')).toHaveText(getModelsPath());

  // Checks: the drawer opens here (no reload, the URL kept) with its Checks row in view.
  await expect(page.getByTestId('day-advanced-drawer')).toHaveCount(0);
  const before = page.url();
  await checks.click();
  await expect(page.getByTestId('day-advanced-drawer')).toBeVisible();
  await expect(page.getByTestId('day-options')).toBeInViewport();
  await expect(page.getByTestId('day-best-engine-per-pose')).toBeVisible();
  expect(page.url()).toBe(before);

  // Get models: Settings → ComfyUI → Models, on the Get models view.
  await card.getByTestId('note-link-get-models').click();
  await expect(page).toHaveURL(/\/settings\?tab=comfyui&section=model-assets&models=get$/);
  const view = page.getByRole('tablist', { name: 'Models view' });
  await expect(view).toBeVisible({ timeout: 30_000 });
  await expect(view.getByRole('tab', { selected: true })).toHaveText(/^Get models/);

  // Arriving with ?advanced=checks (the link from another page, the phone page): the drawer
  // opens at Checks, and the param is taken off so a reload doesn't reopen it.
  for (const path of ['/day', '/m/day']) {
    await seedShort(page);
    await gotoStable(page, `${path}?character=${LEAD_ID}&advanced=checks`);
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('day-advanced-drawer')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('day-options')).toBeInViewport();
    await expect(page).toHaveURL(new RegExp(`${path}\\?character=${LEAD_ID}$`));
  }
});

const SHOT_CAST = 'e2e-note-links-shot';

/**
 * A Shot page: one shot with a take whose card carries the note, open. `open` false: no shot at
 * all (the page opens a Cast's first shot by itself, so "none open" is a Cast with none yet).
 */
function shotPage(open: boolean, run?: Record<string, unknown>) {
  const slot = { id: 'evening', label: 'Evening', location: 'small kitchen', sceneHints: 'cooking' };
  return {
    shared: { activeCharacterId: SHOT_CAST },
    characters: {
      version: 1,
      characters: [
        {
          id: SHOT_CAST,
          name: 'Shot Lead',
          version: 1,
          updatedAt: Date.now(),
          descriptor: 'a woman in her thirties with short dark hair',
          traits: { sex: 'woman' },
          ipAdapter: { imageFilename: 'e2e-note-shot.png', imageUrl: '/icon.svg' },
        },
      ],
      removedIds: [],
    },
    tools: {
      scene: {
        isolateSubject: false,
        scenes: open
          ? [
              {
                id: 'shot-1',
                castId: SHOT_CAST,
                name: 'Kitchen',
                slot,
                dayMood: 'everyday',
                takes: [{ id: 'take-1', promptId: 'take-1', imageUrl: '/icon.svg?take=1', at: 1 }],
                createdAt: 1,
                updatedAt: 1,
              },
            ]
          : [],
        activeSceneId: open ? 'shot-1' : null,
        slots: [slot],
        stills: [
          {
            slotId: 'evening',
            promptId: 'take-1',
            imageUrl: '/icon.svg?take=1',
            status: 'completed',
            referenceNote: NOTE,
          },
        ],
        stillsCharacterId: SHOT_CAST,
        dayMood: 'everyday',
        ...(run ? { run } : {}),
      },
    },
  };
}

test('Shot, a shot open: the take card’s Checks link opens the drawer in place', async ({
  page,
}) => {
  await seedSettingsCacheOnNextLoad(page, shotPage(true), { once: true });
  await gotoStable(page, `/scene?character=${SHOT_CAST}`);
  await dismissBlockingOverlays(page);
  const card = page.getByTestId('day-slot-reference-note-evening');
  await expect(card).toBeVisible({ timeout: 30_000 });
  const checks = card.getByTestId('note-link-advanced-checks');
  await checks.hover();
  await expect(checks).toHaveAttribute('href', `/scene?character=${SHOT_CAST}&advanced=checks`);
  await expect(page.getByTestId('day-advanced-drawer')).toHaveCount(0);
  const before = page.url();
  await checks.click();
  await expect(page.getByTestId('day-advanced-drawer')).toBeVisible();
  await expect(page.getByTestId('day-options')).toBeInViewport();
  expect(page.url()).toBe(before);
});

test('Shot, no shot open: the run log’s Checks link waits for a shot, and says so', async ({
  page,
}) => {
  // A run from before every run went to the server, rendering in another tab of this browser
  // (its lock fresh): this page shows its panel and log, and leaves it running.
  const runId = 'run-note-links';
  await page.addInitScript(id => {
    window.localStorage.setItem(
      'castcut-run-lock-v1',
      JSON.stringify({ runId: id, holder: 'another-tab', at: Date.now() })
    );
  }, runId);
  await seedSettingsCacheOnNextLoad(
    page,
    shotPage(false, {
      id: runId,
      castId: SHOT_CAST,
      label: 'Old run',
      items: [{ sceneId: 'shot-1', include: true }],
      maxTakes: 4,
      maxMinutes: 60,
      skipKept: true,
      state: 'running',
      position: 0,
      log: [{ at: 1, event: 'queued', sceneId: 'shot-1', detail: `p-1 — ${NOTE}` }],
      createdAt: 1,
      updatedAt: 1,
    }),
    { once: true }
  );
  await gotoStable(page, `/scene?character=${SHOT_CAST}`);
  await dismissBlockingOverlays(page);
  const log = page.getByTestId('scene-run-log');
  await expect(log).toBeVisible({ timeout: 30_000 });
  await log.locator('summary').click();
  const checks = log.getByTestId('note-link-advanced-checks');
  await expect(checks).toBeVisible();
  const before = page.url();
  await checks.click();
  // No drawer to show yet: the page stays, says what to do, and opens it with the shot.
  await expect(page.getByTestId('scene-checks-link-waiting')).toHaveText(
    `Open a shot first: ${bestEngineSwitchPath()} opens on it.`
  );
  expect(page.url()).toBe(before);
  await expect(page.getByTestId('day-advanced-drawer')).toHaveCount(0);
  await page.getByTestId('scene-new').click();
  await expect(page.getByTestId('scene-shot')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('day-advanced-drawer')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('day-options')).toBeInViewport();
  await expect(page.getByTestId('scene-checks-link-waiting')).toHaveCount(0);
});

test('phone Shot page: ?advanced=checks opens the mood sheet at Checks', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, shotPage(true), { once: true });
  await gotoStable(page, `/m/scene?character=${SHOT_CAST}&advanced=checks`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-mood-sheet')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('day-advanced-drawer')).toBeVisible();
  await expect(page.getByTestId('day-options')).toBeInViewport();
  await expect(page).toHaveURL(new RegExp(`/m/scene\\?character=${SHOT_CAST}$`));
});

/** Past any notice the shared test server has sent the /queue page by then. */
const NOTICE_SEQ = 1_000_000;

/**
 * A Make longer notice (#380) whose detail wasn't restored for want of SeedVR2: the server's
 * notice, said in the tray and kept in Alerts, has its Get models path as the link that opens it.
 * /api/notices answers with it; no job runs.
 */
test('a finished Make longer notice links Get models, in the tray and in Alerts', async ({
  page,
}) => {
  const body = `Detail wasn’t restored at 3 of 5 part joins: this ComfyUI has no SeedVR2 model. Those start frames were sharpened instead, so the joins may look a little softer. To restore detail, install SeedVR2 from ${getModelsPath()}, then make it longer again.`;
  // The tray's default lifetime is held, so the notice stays while it is checked.
  await page.addInitScript(() => {
    const plain = window.setTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...rest: unknown[]) =>
      delay === 6500 ? 0 : plain(handler, delay, ...rest)) as typeof window.setTimeout;
  });
  // Only the page under test is told, and by the server's rule (what came after `after`). The
  // /queue page the sign-in step opened is still up, and on a slow machine it first asks about now:
  // a one-time answer went to that page, and /day never got it (#583).
  await page.route(/\/api\/notices(?:\?.*)?$/, route => {
    const request = route.request();
    const onDay = new URL(request.frame().url()).pathname === '/day';
    const after = Number(new URL(request.url()).searchParams.get('after') ?? 0);
    const notices =
      onDay && after < NOTICE_SEQ
        ? [
            {
              seq: NOTICE_SEQ,
              key: 'extend:e2e-restore',
              at: Date.now(),
              title: 'Your longer clip is ready',
              body,
              tone: 'success',
            },
          ]
        : [];
    return route.fulfill({ json: { seq: onDay ? NOTICE_SEQ : after, notices } });
  });
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);

  const tray = page.getByTestId('system-tray');
  const trayLink = tray.getByTestId('note-link-get-models');
  await expect(trayLink).toHaveText(getModelsPath(), { timeout: 30_000 });
  await expect(tray).toContainText('then make it longer again.');

  // Alerts keeps it, with the same link.
  await page.getByRole('button', { name: /^Alerts/ }).click();
  const kept = page.getByTestId('notification-bell-panel');
  const alertsLink = kept.getByTestId('note-link-get-models');
  await expect(alertsLink).toHaveText(getModelsPath());
  await alertsLink.click();
  await expect(page).toHaveURL(/\/settings\?tab=comfyui&section=model-assets&models=get$/);
});

// #1034: the Alerts panel must open wholly inside the viewport (not cut off past the left edge).
test('Alerts list opens completely inside the viewport at every width (#1034)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  const dismissOffline = page.getByTestId('llm-offline-dismiss');
  if (await dismissOffline.isVisible().catch(() => false)) {
    await dismissOffline.click();
  }
  const alertsBtn = page.getByRole('button', { name: /^Alerts/ });
  const panel = page.getByTestId('notification-bell-panel');
  await expect(alertsBtn).toBeVisible({ timeout: 30_000 });
  await alertsBtn.click();
  await expect(panel).toBeVisible();

  const widths = [1440, 900, 768, 390, 320] as const;
  const checked: number[] = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(250);
    const btnBox = await alertsBtn.boundingBox();
    if (!btnBox || btnBox.x < 0) {
      // Below the desktop breakpoint the sidebar is tucked off-screen behind the menu button.
      const menuBtn = page.getByRole('button', { name: 'Open navigation menu' });
      await expect(menuBtn, `Open navigation menu button at ${width}px`).toBeVisible();
      await menuBtn.click();
      await page.waitForTimeout(350);
    }
    const openBtnBox = await alertsBtn.boundingBox();
    expect(openBtnBox, `Alerts button box at ${width}px`).not.toBeNull();
    expect(openBtnBox!.x, `Alerts button visible at ${width}px`).toBeGreaterThanOrEqual(0);
    if (!(await panel.isVisible())) {
      await alertsBtn.click();
    }
    await expect(panel, `Alerts panel visible at ${width}px`).toBeVisible();
    const box = await panel.boundingBox();
    expect(box, `panel box at ${width}px`).not.toBeNull();
    expect(box!.x, `panel left edge at ${width}px`).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, `panel right edge at ${width}px`).toBeLessThanOrEqual(width + 1);
    checked.push(width);
  }
  expect(checked).toEqual([...widths]);
});
