import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { putAppKv, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { NORA as DEMO_NORA, SETTINGS as DEMO_SETTINGS } from './helpers/demo-install';

/**
 * Film item 3 (owner, 2026-12-10): the steps row follows the film. With no script the row is the
 * Short's (Cast · Outfit · Short · Cut · Story); with one it is the script's (Cast · Outfit ·
 * Script · Run · Cut). Each card says what it made and opens the right place.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const LEAD = 'e2e-steps-row';
const PARTNER = 'e2e-steps-row-tommy';
const SCRIPT = 'e2e-steps-row-script';
const SHORT_SCRIPT = 'e2e-steps-row-short';

const SOURCE = [
  'INT. KITCHEN - MORNING',
  '',
  'Nora pours coffee.',
  '',
  'NORA',
  'Morning.',
  '',
  'TOMMY',
  'You look tired.',
  '',
  'EXT. STREET - DAY',
  '',
  'MAILMAN',
  'Package for you.',
].join('\n');

const characters = {
  version: 1,
  characters: [
    // Nora keeps an outfit; Tommy doesn't: "1 of 2 dressed".
    {
      id: LEAD,
      name: 'Nora',
      version: 1,
      updatedAt: Date.now(),
      lockedWardrobeId: 'outfit-cropped-sage-slip-dress',
    },
    { id: PARTNER, name: 'Tommy', version: 1, updatedAt: Date.now() },
  ],
  removedIds: [],
};

function script(id: string, name: string, extra: Record<string, unknown> = {}) {
  const now = Date.now();
  return { id, castId: LEAD, name, source: SOURCE, createdAt: now, updatedAt: now, ...extra };
}

const shots = ['a', 'b', 'c'].map((id, index) => ({
  id: `shot-${id}`,
  sceneId: 'sc1',
  purpose: 'dialogue',
  framing: 'waist',
  who: [],
  seconds: 3,
  ...(index === 0 ? { madeSceneId: 'e2e-steps-row-scene-a' } : {}),
}));

/** The scripts, in their own store (castcut-scene-scripts-v1), before the app loads. */
async function seedScripts(page: Page, scripts: unknown[]) {
  await page.goto('/manifest.json');
  await putAppKv(page, { 'castcut-scene-scripts-v1': { version: 1, scripts, removedAt: {} } });
}

test('a Cast whose only script is the board’s Short keeps the Short’s row; Cut opens Cut', async ({
  page,
}) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: LEAD },
    characters,
    tools: {
      day: { shortLink: { castId: LEAD, scriptId: SHORT_SCRIPT, fingerprint: '', syncedAt: 0 } },
    },
  });
  await seedScripts(page, [script(SHORT_SCRIPT, 'Nora’s short')]);
  await gotoStable(page, `/play?character=${LEAD}`);
  await dismissBlockingOverlays(page);
  const steps = page.getByTestId('play-campaign-steps');
  await expect(steps).toHaveAttribute('data-row', 'short', { timeout: 30_000 });
  // The cards (from `sm` up; the phone's list has its own ids).
  await expect(steps.locator('[data-testid^="play-campaign-step-"][data-state]')).toHaveCount(5);
  await expect(page.getByTestId('play-campaign-step-character-made')).toHaveText('Nora');
  await expect(page.getByTestId('play-campaign-step-fitting-made')).toHaveText(/^Kept: \S/);
  await expect(page.getByTestId('play-campaign-step-day-made')).toHaveText('No stills yet');
  await expect(page.getByTestId('play-campaign-step-cut-made')).toHaveText('Waiting for stills');
  // Cut's card opened Short before: it opens Cut now.
  await page.getByRole('button', { name: 'Open: Cut' }).click();
  await expect(page).toHaveURL(/\/cut\?character=e2e-steps-row$/, { timeout: 30_000 });
});

test('a Cast with a script: its own row, what each step made, and where each opens', async ({
  page,
}) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: LEAD },
    characters,
    tools: {
      scene: {
        // The run is this script's, paused at 1 of 3 with a take to check.
        run: {
          id: 'e2e-steps-row-run',
          castId: LEAD,
          scriptId: SCRIPT,
          label: 'Rainy Tuesday',
          state: 'paused',
          items: shots.map(shot => ({ sceneId: `scene-${shot.id}`, include: true })),
          outcomes: { 'scene-shot-a': 'landed' },
          flagged: { 'scene-shot-a': 'Her face drifted' },
          log: [],
          maxTakes: 8,
          maxMinutes: 30,
          skipKept: true,
          position: 1,
        },
      },
    },
  });
  await seedScripts(page, [
    script(SCRIPT, 'Rainy Tuesday', { shots, castMap: { TOMMY: PARTNER, MAILMAN: null } }),
  ]);
  await gotoStable(page, `/play?character=${LEAD}`);
  await dismissBlockingOverlays(page);
  const steps = page.getByTestId('play-campaign-steps');
  await expect(steps).toHaveAttribute('data-row', 'script', { timeout: 30_000 });
  await expect(page.getByTestId('play-campaign-steps-script')).toContainText('Rainy Tuesday');
  await expect(steps.locator('li > div > div > p.type-heading')).toHaveText([
    'Cast',
    'Outfit',
    'Script',
    'Run',
    'Cut',
  ]);
  await expect(page.getByTestId('play-campaign-step-character-made')).toHaveText(
    '2 people · 1 not in the Cast'
  );
  await expect(page.getByTestId('play-campaign-step-fitting-made')).toHaveText('1 of 2 dressed');
  await expect(page.getByTestId('play-campaign-step-script-made')).toHaveText(
    '2 scenes · 3 shots planned'
  );
  const run = page.getByTestId('play-campaign-step-run-made');
  await expect(run).toHaveText('Paused · 1 of 3 · 1 to check');
  await expect(run).toHaveAttribute('data-warn', 'true');
  await expect(page.getByTestId('play-campaign-step-run')).toHaveAttribute('data-state', 'current');
  await expect(page.getByTestId('play-campaign-step-cut-made')).toHaveText('0 of 3 shots kept');
  // The film's line beside the page (Studio's sidebar here; the Film kiosk's header reads the
  // same) counts the script's steps.
  await expect(page.getByRole('complementary').getByText('Film · 3 of 4 · Run')).toBeVisible();

  // Run continues on Script's run panel for this script (keyboard: focus and Enter).
  const continueRun = page.getByRole('button', { name: 'Continue: Run' });
  await continueRun.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(
    /\/script\?character=e2e-steps-row&script=e2e-steps-row-script#run$/,
    { timeout: 30_000 }
  );

  // Cast opens the script's Who's who.
  await gotoStable(page, `/play?character=${LEAD}`);
  await dismissBlockingOverlays(page);
  await page.getByRole('button', { name: 'Open: Cast' }).click();
  await expect(page).toHaveURL(/\/script\?.*script=e2e-steps-row-script#whos-who$/, {
    timeout: 30_000,
  });
  await expect(page.getByTestId('script-speakers')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('script-speakers')).toBeInViewport();
});

// #295: once one card has a picture, every card has a picture area. A step with no picture of
// its own showed it as an empty grey box; it shows the step's icon now. The demo install (the
// README's film.png): Cast and Short have pictures, Outfit, Cut and Story have none.
test('a card with no picture shows its step’s icon, not an empty box', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, DEMO_SETTINGS);
  await gotoStable(page, `/play?character=${DEMO_NORA}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('play-campaign-steps')).toHaveAttribute('data-row', 'short', {
    timeout: 30_000,
  });
  const cast = page.getByTestId('play-campaign-step-character');
  await expect(cast.locator('img').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('play-campaign-step-character-icon')).toHaveCount(0);
  for (const id of ['fitting', 'cut', 'roleplay']) {
    const icon = page.getByTestId(`play-campaign-step-${id}-icon`);
    await expect(icon, id).toBeVisible();
    await expect(icon.locator('svg'), id).toHaveCount(1);
  }
});

// The phone (owner's answer 1): a list, one 56 px row per step, no button in the rows (the one
// Continue is above). Runs in CI with the rest of e2e/.
test('phone: the steps are a list of 56 px rows that open the phone pages', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: LEAD },
    characters,
    tools: {
      scene: {
        run: {
          id: 'e2e-steps-row-run',
          castId: LEAD,
          scriptId: SCRIPT,
          label: 'Rainy Tuesday',
          state: 'paused',
          items: shots.map(shot => ({ sceneId: `scene-${shot.id}`, include: true })),
          outcomes: { 'scene-shot-a': 'landed' },
          flagged: { 'scene-shot-a': 'Her face drifted' },
          log: [],
          maxTakes: 8,
          maxMinutes: 30,
          skipKept: true,
          position: 1,
        },
      },
    },
  });
  await seedScripts(page, [
    script(SCRIPT, 'Rainy Tuesday', { shots, castMap: { TOMMY: PARTNER, MAILMAN: null } }),
  ]);
  await gotoStable(page, `/m/film?character=${LEAD}`);
  await dismissBlockingOverlays(page);
  const list = page.getByTestId('play-steps-list');
  await expect(list).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('play-campaign-steps')).toHaveAttribute('data-row', 'script');
  // The cards are for wider screens.
  await expect(page.getByTestId('play-campaign-step-run')).toBeHidden();
  const rows = list.locator(':scope > li');
  await expect(rows).toHaveCount(5);
  await expect(page.getByTestId('play-steps-row-run-made')).toHaveText(
    'Paused · 1 of 3 · 1 to check'
  );
  await expect(page.getByTestId('play-steps-row-run-link')).toHaveAttribute('aria-current', 'step');
  // No button in the rows: each whole row is the link.
  await expect(list.getByRole('button')).toHaveCount(0);
  await expect(list.getByRole('link')).toHaveCount(5);
  // #295: no row has a picture here (no plates), so each shows its step's icon.
  await expect(list.locator('[data-testid^="play-steps-row-"][data-testid$="-icon"] svg')).toHaveCount(
    5
  );
  // Five rows of 56 px fit the phone's width, about half the old two-column grid's height.
  for (let index = 0; index < 5; index += 1) {
    const box = await rows.nth(index).boundingBox();
    expect(box, `row ${index}`).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(56);
    expect(box!.height).toBeLessThanOrEqual(58);
  }
  const listBox = await list.boundingBox();
  expect(listBox!.width).toBeLessThanOrEqual(360);
  expect(listBox!.height).toBeLessThanOrEqual(300);

  // Run opens the phone's scripts (no /m/script) on this script's run.
  await page.getByTestId('play-steps-row-run-link').click();
  await expect(page).toHaveURL(
    /\/m\/scene\?character=e2e-steps-row&script=e2e-steps-row-script#run$/,
    { timeout: 30_000 }
  );
  // Cut opens the phone's Cut on this script's shots.
  await gotoStable(page, `/m/film?character=${LEAD}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('play-steps-row-cut-link').click();
  await expect(page).toHaveURL(
    /\/m\/cut\?character=e2e-steps-row&from=scenes&script=e2e-steps-row-script$/,
    { timeout: 30_000 }
  );
  await context.close();
});
