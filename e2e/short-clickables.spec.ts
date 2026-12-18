import { test, expect, type Locator, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { openDayAdvanced, openShortSetup } from './helpers/day';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * The clickable rule's Short pilot (docs/ui-clickables.md): value pickers are radio groups with
 * one Tab stop, the board's two views are tabs, and a step that can't apply stays greyed and
 * focusable with its reason in a tip that is inside the screen and closes on Escape.
 */

const CAST = 'e2e-clickables';
const cast = {
  version: 1,
  characters: [
    {
      id: CAST,
      name: 'Pilot Cast',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a woman in her thirties',
      bio: { name: 'Pilot Cast', look: 'a woman', personality: 'calm' },
    },
  ],
  removedIds: [],
};

/** A short with four finished stills (no clips). */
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
      promptId: `pilot-${slot.id}`,
      imageUrl: '/icon.svg',
      status: 'completed',
    })),
  };
}

async function offline(page: Page) {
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
}

async function openShort(page: Page, path: string) {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { day: finishedDay() },
  });
  await gotoStable(page, path);
  await dismissBlockingOverlays(page);
}

/** The tip linked to `control` by aria-describedby. */
async function tipOf(page: Page, control: Locator): Promise<Locator> {
  const id = await control.getAttribute('aria-describedby');
  expect(id, 'the control names its reason').toBeTruthy();
  return page.locator(`[id="${id}"]`);
}

async function expectInViewport(page: Page, tip: Locator) {
  const box = await tip.boundingBox();
  const view = page.viewportSize()!;
  expect(box, 'the tip is laid out').not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(view.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(view.height);
}

test('Short: pickers are radio groups with one Tab stop; Cards / Shot list are tabs', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openShort(page, `/day?character=${CAST}`);
  // The pickers sit in the setup, folded once the short has moments.
  await openShortSetup(page);
  const rating = page.getByRole('radiogroup', { name: 'Rating' }).first();
  await expect(rating).toBeVisible({ timeout: 30_000 });
  await expect(rating.getByRole('radio', { checked: true })).toHaveCount(1);
  await expect(rating.locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
  // The Advanced drawer's Render Good / Best is a picker too.
  await openDayAdvanced(page);
  const render = page.getByRole('radiogroup', { name: 'Render' }).first();
  await expect(render).toBeVisible();
  await expect(render.getByRole('radio', { checked: true })).toHaveCount(1);
  await expect(render.locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
  // A link whose own text ends in "→": the arrow in its inline-block span, out of the underline,
  // and the text exactly as written.
  const asScript = page.getByTestId('day-idea-short').first();
  expect(await asScript.textContent()).toBe('Write it as a script →');
  await expect(asScript.locator('[data-nav-arrow]')).toHaveCSS('display', 'inline-block');

  const views = page.getByRole('tablist', { name: 'Board view' }).first();
  await expect(views.getByRole('tab', { selected: true })).toHaveCount(1);
  await expect(views.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
  const picked = views.getByRole('tab', { selected: true });
  const before = await picked.textContent();
  await picked.focus();
  await page.keyboard.press('ArrowRight');
  await expect(views.getByRole('tab', { selected: true })).not.toHaveText(before ?? '');
});

test('Short offline: Quick stills stays focusable, its reason on focus inside the screen, Escape closes it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await offline(page);
  await openShort(page, `/day?character=${CAST}`);
  const quick = page.getByTestId('day-queue-all').first();
  await expect(quick).toHaveAttribute('aria-disabled', 'true', { timeout: 30_000 });
  await expect(quick).not.toHaveAttribute('disabled');
  const tip = await tipOf(page, quick);
  await expect(tip).toHaveText('ComfyUI is offline. Quick stills waits until it’s back.');
  await expect(tip).toBeHidden();
  await quick.focus();
  await expect(tip).toBeVisible();
  await expectInViewport(page, tip);
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
  // A click does nothing while it can't apply: no job is asked for.
  let queued = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/(prompt|queue)/.test(request.url())) queued += 1;
  });
  await quick.click({ force: true });
  expect(queued).toBe(0);
});

test('phone Short offline: a tap shows the reason inside the screen; Escape closes it', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await offline(page);
  await openShort(page, `/m/day?character=${CAST}`);
  const quick = page.locator('[data-testid="day-queue-all"]:visible').first();
  await expect(quick).toHaveAttribute('aria-disabled', 'true', { timeout: 30_000 });
  const tip = await tipOf(page, quick);
  await quick.scrollIntoViewIfNeeded();
  // aria-disabled: Playwright counts it as not enabled, so the tap is forced (a real tap lands).
  await quick.tap({ force: true });
  await expect(tip).toBeVisible();
  await expectInViewport(page, tip);
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
  await context.close();
});
