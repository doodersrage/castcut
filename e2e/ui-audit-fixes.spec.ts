import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { openDaySlotSheet } from './helpers/day';

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-audit';
const cast = {
  version: 1,
  characters: [
    {
      id: CAST,
      name: 'Audit Cast',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a woman in her thirties',
      bio: { name: 'Audit Cast', look: 'a woman', personality: 'calm' },
    },
  ],
  removedIds: [],
};

/** A Day with four finished stills (no clips). */
function finishedDay() {
  const slots = ['morning', 'afternoon', 'evening', 'night'].map(id => ({
    id,
    label: id[0]!.toUpperCase() + id.slice(1),
    location: `${id} kitchen`,
    sceneHints: 'making coffee',
  }));
  return {
    stillsCharacterId: CAST,
    dayMood: 'everyday',
    activeSlotId: 'morning',
    slots,
    stills: slots.map(slot => ({
      slotId: slot.id,
      promptId: `audit-${slot.id}`,
      imageUrl: '/icon.svg',
      status: 'completed',
    })),
  };
}

test('ComfyUI offline: banner, named chip, Queue and Animate disabled', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { __castcutRenderOffline: boolean }).__castcutRenderOffline = true;
  });
  await page.route('**/api/health**', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ llm: { ok: true }, comfyui: { ok: false }, diffusers: { ok: false } }),
    })
  );
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { day: finishedDay() },
  });
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('render-offline-banner').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('render-offline-banner').first()).toContainText(
    'ComfyUI is offline'
  );
  // The app's status line (it replaced the sidebar's health dot) says it in words.
  const chip = page.locator('[data-testid="app-status-line"]:visible').first();
  await expect(chip).toHaveAttribute('data-engine', 'offline');
  await expect(chip).toContainText('ComfyUI offline');
  // Greyed, still focusable, and each says why (clickable rule line 9).
  const queue = page.getByTestId('day-queue-all').first();
  await expect(queue).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('day-animate-all').first()).toHaveAttribute('aria-disabled', 'true');
  const reasonId = await queue.getAttribute('aria-describedby');
  expect(reasonId).toBeTruthy();
  await expect(page.locator(`[id="${reasonId}"]`)).toHaveText(
    'ComfyUI is offline. Quick stills waits until it’s back.'
  );
});

test('Animate all on MiniMax-H3: a Full / Draft size, kept after a reload', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: { day: finishedDay(), video: { dayClips: 'h3' } },
    },
    { once: true }
  );
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  const size = page.getByTestId('day-animate-all-size').first();
  await expect(size).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('day-animate-all-size-full').first()).toHaveAttribute(
    'aria-checked',
    'true'
  );
  const draft = page.getByTestId('day-animate-all-size-draft').first();
  await expect(async () => {
    await draft.click();
    await expect(draft).toHaveAttribute('aria-checked', 'true', { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await page.waitForTimeout(1_500); // the settings cache saves after a short delay
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-animate-all-size-draft').first()).toHaveAttribute(
    'aria-checked',
    'true',
    { timeout: 30_000 }
  );
});

test('phone: Animate all on MiniMax-H3 offers the Draft size', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { day: finishedDay(), video: { dayClips: 'h3' } },
  });
  await gotoStable(page, '/m/day');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-animate-all-size').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('day-animate-all-size-draft').first()).toHaveText('Draft (768)');
});

test('Animate all on other engines: no size choice', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { day: finishedDay() },
  });
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-animate-all').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('day-animate-all-size')).toHaveCount(0);
});

test('Online: no banner; the Made with tray names what a still used', async ({ page }) => {
  await page.route('**/api/comfyui/history/workflow**', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        promptId: 'audit-morning',
        comfyUrl: 'http://127.0.0.1:9',
        workflow: {
          '900': { class_type: 'LoadImage', inputs: { image: 'day-vacation-keep-a.png' } },
          '901': {
            class_type: 'LoadImage',
            inputs: { image: 'day-pose-guide-sit-a1b2c3-x1-0123456789abcdef.png' },
          },
          '902': { class_type: 'LoadImage', inputs: { image: 'day-face-id-ref-c.png' } },
        },
      }),
    })
  );
  await page.route('**/api/comfyui/view?**type=input**', route =>
    route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' })
  );
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { day: finishedDay() },
  });
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-queue-all').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('render-offline-banner')).toHaveCount(0);
  await openDaySlotSheet(page, 'morning');
  const tray = page.getByTestId('day-slot-references').first();
  await expect(tray).toBeVisible({ timeout: 15_000 });
  await expect(tray.getByTestId('day-slot-references-face')).toContainText('Face');
  await expect(tray.getByTestId('day-slot-references-look')).toContainText('Look');
  await expect(tray.getByTestId('day-slot-references-pose')).toContainText('Pose guide');
  await expect(tray.getByTestId('day-slot-references-place')).toContainText('morning kitchen');
  // Change or keep: the face opens the Cast; the pose can be pinned for the next take.
  await expect(tray.getByTestId('day-slot-references-face-change')).toHaveAttribute(
    'href',
    /\/characters\/e2e-audit/
  );
  await tray.getByTestId('day-slot-references-pose-keep').click();
  await expect(tray.getByTestId('day-slot-references-pose-keep')).toHaveCount(0);
});

test('Film steps: Cast, Short and Cut are counted; the optional steps are named', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.sessionStorage.setItem(
      'play-campaign-v1',
      JSON.stringify({ version: 1, characterId: 'e2e-audit', stepIndex: 3, updatedAt: Date.now() })
    );
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
  });
  await gotoStable(page, '/play?character=e2e-audit');
  await dismissBlockingOverlays(page);
  // The steps are one row of cards under the film (2026-11-05); Cut is 3, Outfit optional.
  const steps = page.getByTestId('play-campaign-steps');
  await expect(steps).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('play-campaign-step-cut')).toContainText('Step 3');
  // Named as the Cut tab; "Cut film" is only Cut's encode button (Film item 1).
  await expect(page.getByTestId('play-campaign-step-cut')).toContainText('Cut');
  await expect(page.getByTestId('play-campaign-step-cut')).not.toContainText('Cut film');
  await expect(page.getByTestId('play-campaign-step-fitting')).toContainText('Optional');
  // The highlighted step is the film's (Day); the retired Look is not listed.
  await expect(page.getByTestId('play-campaign-step-day')).toContainText('Continue');
  await expect(page.getByTestId('play-campaign-step-moodboard')).toHaveCount(0);
});

test('a tool’s page keeps the film in view: its steps in the bar, whose film it is under More', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('comfy-workspace-mode-v1', 'studio');
    localStorage.setItem('comfy-workspace-mode-chosen-v1', '1');
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { day: finishedDay() },
  });
  await gotoStable(page, '/inpaint');
  await dismissBlockingOverlays(page);
  const steps = page.getByRole('navigation', { name: 'Film sections' });
  for (const step of ['Film', 'Short', 'Shot', 'Cut'])
    await expect(steps.getByRole('link', { name: step, exact: true })).toBeVisible({
      timeout: 30_000,
    });
  const about = page.getByTestId('more-film-about');
  await expect(about).toHaveText('Film about Audit Cast', { timeout: 30_000 });
  await page.getByTestId('play-kiosk-more').click();
  await expect(about).toBeVisible();
  // Whole also when the menu is taller than the screen and scrolls (it was squeezed to nothing).
  await page.setViewportSize({ width: 1280, height: 500 });
  expect((await about.boundingBox())!.height).toBeGreaterThan(12);
});
