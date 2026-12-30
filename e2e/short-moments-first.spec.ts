import { expect, test, type Page } from '@playwright/test';
import { NORA, SETTINGS } from './helpers/demo-install';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { routeFetchRead } from './helpers/read-retry';
import { isolateServerStorage } from './helpers/storage';

/**
 * Short: the moments come first (owner brief, 2026-12-11). Once a short has moments, the idea
 * box, the plan bar, the "Held across the short" chips and the Look & clothing row fold into one
 * line, and the cards start in the top third of a 1440×900 screen. The line opens and closes by
 * mouse and from the keyboard, and the controls inside work once it is open. A short with no
 * moments shows its setup open, with no line. On the demo install (e2e/helpers/demo-install.ts).
 */

const DESK = { width: 1440, height: 900 };

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

async function openShort(page: Page, settings: Record<string, unknown>): Promise<void> {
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
  await isolateServerStorage(page);
  // A ready install, as the README pictures are taken (scripts/screenshots.mts --ready): the
  // test server has no ComfyUI or LLM, and their "offline" banner would sit above the page.
  await page.route('**/api/health', async route => {
    const response = await routeFetchRead(route);
    const body = (await response.json()) as Record<string, Record<string, unknown> | undefined>;
    for (const key of ['comfyui', 'llm'] as const) {
      if (body[key]) body[key] = { ...body[key], ok: true, error: undefined };
    }
    await route.fulfill({ response, json: body });
  });
  // No server notices either, a guard against leftovers: the test server is shared with the specs
  // before this one, and their data can leave notices ("4 films can't be sent out: could not
  // check", in CI's e2e shard 2, 2026-12-14). That one didn't move the cards; it isn't this test's.
  await page.route(/\/api\/notices(?:\?.*)?$/, route =>
    route.fulfill({ json: { notices: [], seq: 0 } })
  );
  // Nor the files check (as one-main-action.spec.ts): an earlier spec's ComfyUI stand-in can leave
  // its node list cached on the server (fast-final-offer.spec.ts, shard 2), and with no ComfyUI
  // folder in CI the check then lists face finish's files as missing above the cards. Unanswered,
  // the check shows nothing, as with no ComfyUI to ask.
  await page.route('**/api/comfyui/assets**', route =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 503, json: { error: 'Not checked in this spec.' } })
      : route.fallback()
  );
  await page.goto('/manifest.json');
  await seedSettingsCacheOnNextLoad(page, settings);
  await page.goto(`/day?character=${NORA}`, { waitUntil: 'domcontentloaded' });
  await dismissBlockingOverlays(page);
}

test.describe('Short: the moments come first', () => {
  test.use({ viewport: DESK });

  test('with moments, the setup is one line and the cards start in the top third', async ({
    page,
  }) => {
    await openShort(page, SETTINGS);
    const line = page.getByTestId('short-setup-line');
    await expect(line).toBeVisible({ timeout: 30_000 });
    await expect(line).toHaveAttribute('aria-expanded', 'false');
    await expect(line).toContainText('4 moments');
    // Folded: none of the four blocks shows (they stay in the page, hidden).
    for (const id of ['day-idea', 'day-plan-bar', 'day-continuity', 'day-outfit-row']) {
      await expect(page.getByTestId(id).first()).toBeHidden();
    }

    const card = page.getByTestId('day-progress-morning');
    await expect(card).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect
      .poll(async () => card.evaluate(el => Math.round(el.getBoundingClientRect().top)))
      .toBeLessThanOrEqual(DESK.height / 3);

    // Mouse: open, and the setup is all there.
    await line.click();
    await expect(line).toHaveAttribute('aria-expanded', 'true');
    for (const id of ['day-idea', 'day-plan-bar', 'day-continuity', 'day-outfit-row']) {
      await expect(page.getByTestId(id).first()).toBeVisible();
    }
    // A control inside works: Weather → Rain, said on the line and on the held chips.
    await page.getByTestId('day-weather').selectOption('rain');
    await expect(page.getByTestId('day-weather')).toHaveValue('rain');
    await expect(line).toContainText('Rain');
    await expect(page.getByTestId('day-continuity-style')).toContainText('Weather · rain');
    // …and the Advanced drawer opens from the plan bar inside it.
    await page.getByTestId('day-quality-advanced').click();
    await expect(page.getByTestId('day-advanced-drawer')).toBeVisible();

    // Mouse: close. The drawer folds away with the rest.
    await line.click();
    await expect(line).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('day-plan-bar')).toBeHidden();
    await expect(page.getByTestId('day-advanced-drawer')).toBeHidden();

    // Keyboard: Enter opens, Space closes; the line names what it controls.
    const controls = (await line.getAttribute('aria-controls'))?.split(' ') ?? [];
    expect(controls.length).toBeGreaterThan(0);
    for (const id of controls) {
      await expect(page.locator(`[id="${id}"]`)).toHaveCount(1);
    }
    await line.focus();
    await page.keyboard.press('Enter');
    await expect(line).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('day-plan-bar')).toBeVisible();
    await expect(line).toBeFocused();
    await page.keyboard.press('Space');
    await expect(line).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('day-plan-bar')).toBeHidden();
  });

  test('with no moments yet, the setup shows open and there is no line', async ({ page }) => {
    // A new short: the demo's cards with nothing written and no stills.
    const day = SETTINGS.tools.day;
    await openShort(page, {
      ...SETTINGS,
      tools: {
        ...SETTINGS.tools,
        day: {
          ...day,
          slots: day.slots.map(slot => ({ id: slot.id, label: slot.label })),
          stills: [],
        },
      },
    });
    await expect(page.getByTestId('day-progress-morning')).toBeVisible({ timeout: 30_000 });
    // The seeded short has loaded (Nora is its lead), not the page's first defaults.
    await expect(page.getByTestId('day-setup-chip').first()).toContainText('Nora', {
      timeout: 30_000,
    });
    for (const id of ['day-idea', 'day-plan-bar', 'day-outfit-row']) {
      await expect(page.getByTestId(id).first()).toBeVisible();
    }
    await expect(page.getByTestId('short-setup-line')).toHaveCount(0);
    // Typing an idea keeps it open (it would fold once the moments are written).
    await page.getByTestId('day-idea-input').fill('a rainy Saturday');
    await expect(page.getByTestId('day-idea-input')).toHaveValue('a rainy Saturday');
    await expect(page.getByTestId('day-plan-bar')).toBeVisible();
  });
});
