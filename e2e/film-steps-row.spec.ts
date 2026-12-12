import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { putAppKv, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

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
